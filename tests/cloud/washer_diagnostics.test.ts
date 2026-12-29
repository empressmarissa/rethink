import { test } from 'node:test'
import assert from 'node:assert/strict'
import { washerDiagnostics } from '@/cloud/washer_diagnostics'
import { identity } from '@/cloud/devices/x7_profile'
import AABBDevice from '@/cloud/devices/aabb_device'
import { MockThinq2Device } from '@/tests/helpers/mocks'
import { frame, record } from '@/tests/helpers/x7'
import { txPacket } from '@/cloud/thinq2/clip'

const washer = () =>
    new MockThinq2Device('private-id', { modelId: 'VCEWL2QEUK', modelName: 'F4X7011TBB', deviceType: '201' })
const profile = { id: identity(washer()), offset: 40 }

test('washer trace is off by default, expires and cannot renew on reconnect or restart', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 100000 })
    const log = t.mock.method(console, 'info', () => {})
    for (const value of [
        undefined,
        '',
        true,
        'invalid',
        new Date(99000).toISOString(),
        new Date(Date.now() + 7200001).toISOString(),
    ]) {
        assert.equal(washerDiagnostics(value, profile), undefined)
    }
    assert.equal(log.mock.callCount(), 0)
    const until = new Date(Date.now() + 1000).toISOString()
    const observe = washerDiagnostics(until, profile)!
    const device = washer()
    observe(device)
    assert.equal(log.mock.callCount(), 2)
    t.mock.timers.tick(1000)
    device.inject(frame('washer', record('washer', 0, 114, 0, true)))
    device.emit('close')
    observe(washer())
    assert.equal(washerDiagnostics(until, profile), undefined)
    assert.equal(log.mock.callCount(), 2)
})

test('washer observation keeps before/after status across reconnects and sends nothing', (t) => {
    const rows: any[] = []
    t.mock.method(console, 'info', (line: string) => {
        assert.doesNotMatch(line, /private|VCEWL2QEUK|secret/)
        rows.push(JSON.parse(line.slice('washer-trace '.length)))
    })
    const observe = washerDiagnostics(new Date(Date.now() + 60000).toISOString(), profile)!
    const first = washer()
    observe(first)
    const standby = record('washer', 1, 114, 0, true)
    const asleep = record('washer', 0, 114, 0, true)
    first.inject(frame('washer', standby))
    first.inject(frame('washer', asleep, standby))
    assert.equal(rows[3].previous.remote, true)
    assert.deepEqual(rows[3].current.xor, { 21: 1 })
    assert.equal(first.outbox.length + first.sent.length, 0)
    first.emit('close')
    first.inject(frame('washer', standby))
    const second = washer()
    observe(second)
    second.sendRaw(txPacket(AABBDevice.frame(Buffer.from('f0a10100', 'hex'))))
    second.inject(AABBDevice.frame(Buffer.from('2000a100', 'hex')))
    second.inject(frame('washer', record('washer', 1, 114, 0, false)))
    second.inject(frame('washer', standby))
    assert.deepEqual(
        rows.map((r) => r.event),
        ['enabled', 'connected', 'rx', 'rx', 'disconnected', 'connected', 'tx', 'rx', 'rx', 'rx'],
    )
    assert.equal(rows[6].type, 0xa1)
    assert.equal(rows[7].replyTo, 0xa1)
    assert.equal(rows[8].current.remote, false)
    assert.deepEqual(rows[8].current.xor, { 21: 1, 40: 16 })
    assert.equal(rows[9].current.remote, true)
    assert.deepEqual(rows[9].current.xor, { 40: 16 })
    assert.equal(second.outbox.length + second.sent.length, 1)
})

test('only the paired washer is traced and unrecognised data stays private', (t) => {
    const rows: string[] = []
    t.mock.method(console, 'info', (line: string) => rows.push(line))
    const observe = washerDiagnostics(new Date(Date.now() + 60000).toISOString(), profile)!
    for (const modelId of ['VCEWL2QEUK', 'SDH_X7_7008']) {
        const other = new MockThinq2Device('other', { modelId, modelName: 'other', deviceType: '201' })
        observe(other)
        other.inject(frame('washer', record('washer', 1, 114, 0)))
    }
    assert.equal(rows.length, 1)
    const device = washer()
    observe(device)
    device.onPacket({ cmd: 'secret', type: 1, data: 'secret' })
    device.inject(Buffer.from('secret'))
    device.inject(AABBDevice.frame(Buffer.from('20eb' + Buffer.from('secret').toString('hex'), 'hex')))
    assert.match(rows[2], /"other":true/)
    assert.match(rows[3], /"invalid":true/)
    assert.match(rows[4], /"invalid":true/)
    assert.doesNotMatch(rows.join(''), /secret|736563726574|private|VCEWL2QEUK/)
    for (let i = 0; i < 4050; i++) device.inject(Buffer.alloc(0))
    assert.equal(rows.length, 4000)
})
