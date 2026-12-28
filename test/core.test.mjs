import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { start } from '../server/core.mjs'

async function fixture(t) {
  const service = await start({
    dist: new URL('../', import.meta.url),
    tool: {
      handle({path, body}) {
        if (path === '/api/check') return { ok: body.value }
        if (path === '/api/internal') throw new Error('private detail')
      }
    }
  })
  t.after(service.close)
  const { origin } = service
  async function visit() {
    const res = await fetch(origin)
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    const cookie = res.headers.get('set-cookie').split(';')[0]
    const token = (await res.text()).match(/name="desk-token" content="(\w{64})"/)[1]
    return { cookie, 'x-desk-token': token, origin, 'content-type': 'application/json' }
  }
  const post = (headers, body = '{"value":true}', path = '/api/check') =>
    fetch(origin + path, {method:'POST', body, headers})
  return { origin, visit, post }
}

test('same-origin browser requests need a matching cookie and page token', async t => {
  const { post, visit } = await fixture(t)
  const headers = await visit()
  const res = await post(headers)
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), {ok:true})
  for (const wrong of [{origin:'https://other.invalid'}, {origin:''}, {cookie:''},
      {'x-desk-token':''}, {cookie:(await visit()).cookie}]) {
    assert.equal((await post({...headers,...wrong})).status, 403)
  }
})

test('rejects unexpected host before opening a session', async t => {
  const { origin } = await fixture(t)
  const status = await new Promise((resolve, reject) => {
    const req = request(origin, {headers:{Host:'other.invalid'}}, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(status, 403)
})

test('validates JSON type and size, hides internal failures, serves only built assets', async t => {
  const { post, visit, origin } = await fixture(t)
  const headers = await visit()
  assert.equal((await post(headers, '[]')).status, 400)
  assert.equal((await post(headers, '{')).status, 400)
  assert.equal((await post({...headers,'content-type':'text/plain'})).status, 415)
  assert.equal((await post(headers, 'a'.repeat(4 * 1024 * 1024 + 1))).status, 413)
  const failed = await post(headers, '{}', '/api/internal')
  assert.equal(failed.status, 500)
  assert.doesNotMatch(await failed.text(), /private detail/)
  assert.equal((await fetch(origin + '/package.json')).status, 404)
})

test('local status checks need a valid session and never invoke a remote tool', async t => {
  let calls = 0
  const service = await start({
    dist:new URL('../', import.meta.url),
    tool:{handle(){ calls++; throw new Error('unexpected tool invocation') }}
  })
  t.after(service.close)
  const {origin} = service
  const page = await fetch(origin)
  const cookie = page.headers.get('set-cookie').split(';')[0]
  const token = (await page.text()).match(/name="desk-token" content="(\w{64})"/)[1]
  const ping = proof => fetch(origin + '/api/desk/status', {
    method:'POST', body:'{}',
    headers:{origin,cookie,'content-type':'application/json','x-desk-token':proof}
  })
  assert.equal((await ping('other')).status,403)
  assert.deepEqual(await (await ping(token)).json(),{ app:'Termway' })
  assert.equal(calls,0)
})
