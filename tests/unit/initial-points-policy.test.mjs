import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { PGlite } from '@electric-sql/pglite'
import { buildPointsBalanceMessage } from '../../api/_lib/line-flex.ts'
import { getRemainingTripGenerations, INITIAL_POINTS, TRIP_GENERATION_COST } from '../../src/services/points/pointsPolicy.ts'

const migration = name => readFileSync(new URL(`../../supabase/migrations/${name}.sql`, import.meta.url), 'utf8')
const previousGrant = '20261027111646_initial_points_concurrency'
const newGrant = '20261207030901_initial_points_40'
const userId = suffix => `00000000-0000-4000-8000-00000000000${suffix}`
const lineId = 'U' + 'a'.repeat(32)

test('Web and LINE derive generation counts from the current balance', () => {
  assert.equal(INITIAL_POINTS, 40)
  assert.equal(TRIP_GENERATION_COST, 20)
  for (const [balance, count] of [[100, 5], [40, 2], [20, 1], [19, 0], [0, 0]]) {
    assert.equal(getRemainingTripGenerations(balance), count)
    const message = buildPointsBalanceMessage(balance, 'https://tripneeder.example')
    assert.equal(message.altText, `目前點數 ${balance} 點，可生成 ${count} 次`)
    assert.ok(message.contents.body.contents.some(item => item.text === `點 · 可生成 ${count} 次`))
  }
})

test('the 40-point migration works with the existing auth, LINE, and payment RPCs', async t => {
  const db = new PGlite()
  t.after(() => db.close())
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT (auth.jwt()->>'sub')::uuid
    $$;
    GRANT USAGE ON SCHEMA auth TO anon, authenticated, service_role;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated, service_role;
  `)
  for (const name of [
    '001_points_schema', '002_points_consumption', '004_point_transactions_retention',
    '005_user_persona', '006_persona_transport_mode', '007_persona_people',
    '008_fix_initial_points_logic', '20261027103330_points_column_write_acl',
    previousGrant, '20261027220000_paid_generation_consistency_v1',
  ]) {
    await db.exec(migration(name))
  }
  await db.exec('ALTER TABLE public.profiles ADD COLUMN line_user_id text UNIQUE')
  await db.exec(readFileSync(new URL('../fixtures/line-rpc-contract.sql', import.meta.url), 'utf8'))

  const addUser = id => db.query('INSERT INTO auth.users VALUES ($1)', [id])
  const ledger = async id => (await db.query(`
    SELECT type, amount, balance_after FROM public.point_transactions
    WHERE user_id = $1 ORDER BY balance_after DESC
  `, [id])).rows
  async function asRole(role, action) {
    await db.exec(`SET ROLE ${role}`)
    try {
      return await action()
    } finally {
      await db.exec('RESET ROLE')
    }
  }
  function asUser(id, provider, action) {
    return asRole('authenticated', async () => {
      await db.query("SELECT set_config('request.jwt.claims', $1, false)", [
        JSON.stringify({ sub: id, email: `${provider}@example.invalid`, app_metadata: { provider } }),
      ])
      return action()
    })
  }
  const initialize = async (id, provider = 'google') => asUser(id, provider, async () => {
    const { rows } = await db.query('SELECT * FROM public.initialize_user_profile()')
    assert.equal(rows[0].has_received_initial_points, true)
    return rows[0].points_balance
  })
  const existing = userId(1)
  const newcomer = userId(2)
  const legacyUnclaimed = userId(3)
  const bind = id => asRole('service_role', () => db.query('SELECT public.bind_line_user($1, $2)', [id, lineId]))
  const readLineBalance = async () => asRole('service_role', async () => {
    const { rows } = await db.query('SELECT public.get_line_user_profile($1) AS profile', [lineId])
    return rows[0].profile.points_balance
  })

  await addUser(existing)
  assert.equal(await initialize(existing), 100)
  await asUser(existing, 'google', () => db.query('SELECT * FROM public.consume_points_for_analysis()'))
  const oldHistory = await ledger(existing)
  await addUser(legacyUnclaimed)
  const { rows: [placeholder] } = await db.query(`
    INSERT INTO public.profiles (id, email) VALUES ($1, 'legacy@example.invalid')
    RETURNING points_balance, has_received_initial_points
  `, [legacyUnclaimed])
  assert.deepEqual(placeholder, { points_balance: 0, has_received_initial_points: false })
  await db.exec(migration(newGrant))

  await t.test('previously initialized account keeps balance and historical transactions', async () => {
    assert.equal(await initialize(existing), 80)
    assert.deepEqual(await ledger(existing), oldHistory)
  })

  await t.test('new Google account and first initialization of another provider get one grant each', async () => {
    await addUser(newcomer)
    for (const [id, provider] of [[newcomer, 'google'], [legacyUnclaimed, 'email']]) {
      assert.equal(await initialize(id, provider), INITIAL_POINTS)
      assert.equal(await initialize(id, provider), INITIAL_POINTS)
      assert.deepEqual(await ledger(id), [{ type: 'initial', amount: 40, balance_after: 40 }])
    }
  })

  await t.test('relink and repeat login keep one wallet, which pays for exactly two generations', async () => {
    await bind(newcomer)
    assert.equal(await readLineBalance(), 40)
    const generate = suffix => asRole('service_role', async () => {
      const id = userId(suffix)
      const { rows } = await db.query("SELECT public.claim_trip_generation($1, $2, '{}') AS claim", [newcomer, id])
      const response = JSON.stringify({ plans: [{ id: 'fixture' }] })
      return db.query('SELECT public.complete_paid_trip_generation($1, $2, $3, $4)', [
        newcomer, id, rows[0].claim.attemptToken, response,
      ])
    })
    await generate(4)
    assert.equal(await readLineBalance(), 20)
    await asRole('service_role', () => db.query('SELECT public.unbind_line_user($1)', [newcomer]))
    assert.equal(await initialize(newcomer), 20)
    await bind(newcomer)
    await bind(newcomer)
    await generate(5)
    assert.equal(await readLineBalance(), 0)
    await assert.rejects(generate(6), /Insufficient points/)
    assert.equal(await initialize(newcomer), 0)
    assert.deepEqual(await ledger(newcomer), [
      { type: 'initial', amount: 40, balance_after: 40 },
      { type: 'consume', amount: -20, balance_after: 20 },
      { type: 'consume', amount: -20, balance_after: 0 },
    ])
  })

  await t.test('restoring the previous function affects future grants only', async () => {
    const history = await ledger(newcomer)
    await db.exec(migration(previousGrant))
    assert.equal(await initialize(newcomer), 0)
    assert.deepEqual(await ledger(newcomer), history)
    const future = userId(7)
    await addUser(future)
    assert.equal(await initialize(future), 100)
  })
})
