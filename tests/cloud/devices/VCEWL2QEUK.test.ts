import { test } from 'node:test'
import assert from 'node:assert/strict'
import AABBDevice from '@/cloud/devices/aabb_device'
import { setup, frame, record } from '@/tests/helpers/x7'

test('VCEWL2QEUK rejects a dryer device type', () => {
    const { info, dev, drop } = setup('washer', undefined, '202')
    assert.equal(info, undefined)
    assert.equal(dev.outbox.length, 0)
    drop()
})
test('VCEWL2QEUK reads only the current programme and hides the idle estimate', () => {
    const { dev, state, drop, info } = setup('washer')
    assert.equal(dev.outbox.length, 1)
    const cotton = record('washer', 1, 46, 36)
    const wool = record('washer', 1, 94, 36)
    dev.inject(frame('washer', cotton))
    assert.equal(state.course, 'Cotton')
    assert.equal(state.power, 'ON')
    assert.equal(state.remaining_time, 'None')
    dev.inject(frame('washer', wool, cotton))
    assert.equal(state.course, 'Hand/Wool')
    const bad = frame('washer', cotton)
    bad[21] ^= 1
    dev.inject(bad)
    assert.equal(state.course, 'Hand/Wool')
    dev.inject(AABBDevice.frame(Buffer.concat([Buffer.from([32, 235]), cotton])))
    assert.equal(state.course, 'Cotton')
    wool[5] = 11
    dev.inject(frame('washer', wool))
    dev.inject(frame('washer', Buffer.alloc(64)))
    assert.notEqual(state.course, 'Hand/Wool')
    drop()
    assert.equal(info.availability, 'offline')
})
test('VCEWL2QEUK suppresses frozen programme and time after Drum clean', () => {
    const { status, state, drop } = setup('washer')
    status(41, 85, 72)
    assert.equal(state.course, 'Drum clean')
    assert.equal(state.remaining_time, 72)
    status(41, 85, 70)
    assert.equal(state.remaining_time, 70)
    status(0, 85, 70)
    assert.equal(state.power, 'OFF')
    assert.equal(state.remaining_time, 'None')
    assert.equal(state.course, 'None')
    drop()
})
