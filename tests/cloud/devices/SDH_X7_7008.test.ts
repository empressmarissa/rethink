import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup, frame, record } from '@/tests/helpers/x7'

test('SDH_X7_7008 uses byte 20 for AI Dry and waits for sensing', () => {
    const { status, state, drop, dev } = setup('dryer')
    status(1, 7)
    assert.equal(state.course, 'Cotton')
    const ai = record('dryer', 14, 28, 90)
    ai[5] = 7
    dev.inject(frame('dryer', ai))
    assert.equal(state.course, 'AI Dry')
    assert.equal(state.status, 'Detecting')
    assert.equal(state.remaining_time, 'None')
    status(2, 28, 85)
    assert.equal(state.remaining_time, 85)
    status(3, 28, 85)
    assert.equal(state.status, 'Paused')
    status(2, 28, 84)
    assert.equal(state.status, 'Drying')
    assert.equal(state.remaining_time, 84)
    // An ordinary AI Dry run entered condenser cleaning with 15 minutes left.
    status(17, 28, 15)
    assert.equal(state.status, 'Condenser clean')
    assert.equal(state.course, 'AI Dry')
    assert.equal(state.remaining_time, 15)
    drop()
})
test('SDH_X7_7008 distinguishes delay, sleep and invalid layouts', () => {
    const { dev, state, drop } = setup('dryer')
    const r = record('dryer', 1, 7, 30)
    r[26] = 8
    r.writeUInt16BE(220, 7)
    dev.inject(frame('dryer', r))
    assert.equal(state.status, 'Delayed')
    assert.equal(state.remaining_time, 220)
    r[27] = 0
    r[13] = 2
    dev.inject(frame('dryer', r))
    assert.notEqual(state.status, 'Drying')
    r[13] = 0
    r[26] = 2
    dev.inject(frame('dryer', r))
    assert.equal(state.status, 'Sleep')
    assert.equal(state.power, 'OFF')
    r[0] = 10
    r[26] = 0
    dev.inject(frame('dryer', r))
    assert.notEqual(state.status, 'Off')
    drop()
})
