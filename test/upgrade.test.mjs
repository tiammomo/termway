import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocket } from 'ws'
import { start } from '../server/core.mjs'
import * as tool from '../server/tool.mjs'

test('SSH WebSocket requires matching origin, route, cookie and page token', async t => {
  const service = await start({tool, dist:new URL('../',import.meta.url)})
  t.after(service.close)
  const {origin} = service
  const page = await fetch(origin)
  const cookie = page.headers.get('set-cookie').split(';')[0]
  const token = (await page.text()).match(/name="desk-token" content="(\w{64})"/)[1]
  function open({source=origin, path='/api/ssh', proof=token, session=cookie}={}) {
    return new WebSocket(origin.replace('http:', 'ws:') + path, 'desk.' + proof, {
      origin:source, headers:{Cookie:session}, handshakeTimeout:2000,
    })
  }
  for (const invalid of [
    {source:'https://other.invalid'}, {path:'/api/unknown'}, {proof:'wrong'}, {session:''},
  ]) {
    await assert.rejects(once(open(invalid),'open'))
  }
  const client = open()
  await once(client,'open')
  client.close()
  await once(client,'close')
})
