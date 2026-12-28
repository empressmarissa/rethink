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

test('RHX7010TBB panel changes report actual levels, mode and independent switches', () => {
    const { dev, state, drop } = setup('dryer')
    const r = record('dryer', 1, 7, 150)
    const report = () => dev.inject(frame('dryer', r))
    r[2] = 3
    r[24] = 32
    for (const [level, label] of [
        [3, 'Cupboard'],
        [5, 'Extra'],
        [1, 'Iron'],
        [3, 'Cupboard'],
    ] as const) {
        r[1] = level
        report()
        assert.equal(state.dry_level, label)
    }
    for (const [flags, damp, crease] of [
        [96, 'ON', 'OFF'],
        [32, 'OFF', 'OFF'],
        [40, 'OFF', 'ON'],
        [32, 'OFF', 'OFF'],
    ] as const) {
        r[24] = flags
        report()
        assert.equal(state.damp_alert, damp)
        assert.equal(state.wrinkle_care, crease)
    }
    r[5] = r[20] = 21
    r[1] = 0
    report()
    assert.equal(state.course, 'Timed Dry')
    assert.equal(state.dry_level, 'None')
    r[5] = 58
    r[20] = 38
    report()
    assert.equal(state.course, 'TurboDry')
    r[5] = r[20] = 6
    for (const [mode, label] of [
        [3, 'Turbo'],
        [2, 'Efficiency'],
        [3, 'Turbo'],
    ] as const) {
        r[2] = mode
        report()
        assert.equal(state.course, 'Mixed Fabric')
        assert.equal(state.dry_mode, label)
    }
    r[13] = 0
    report()
    assert.equal(state.dry_mode, 'None')
    assert.equal(state.wrinkle_care, 'None')
    drop()
})

test('RHX7010TBB uses the panel course across the extended dial, including maintenance', () => {
    const { dev, state, drop } = setup('dryer')
    // First field, panel field, physical display. The firmware reports
    // different numbers for AI Dry, Easy Ironing, Rainy Days and TurboDry.
    for (const [first, code, name] of [
        [7, 7, 'Cotton'],
        [10, 10, 'Delicates'],
        [25, 25, 'Eco'],
        [9, 9, 'Quick 30'],
        [5, 5, 'Easy Care'],
        [16, 16, 'Allergy care'],
        [19, 19, 'Drum Care'],
        [13, 13, 'Air Dry'],
        [17, 17, 'Super Dry'],
        [51, 35, 'Easy Ironing'],
        [50, 34, 'Rainy Days'],
        [2, 2, 'Towels'],
        [4, 4, 'Duvet'],
        [15, 15, 'Bedding Refresh'],
        [14, 14, 'Warm Air'],
        [114, 114, 'Crease Prevention'],
        [58, 38, 'TurboDry'],
        [11, 11, 'Wool'],
        [21, 21, 'Timed Dry'],
        [8, 8, 'Activewear'],
        [12, 12, 'Rack Dry'],
        [20, 20, 'Down Jacket Refresh'],
        [44, 28, 'AI Dry'],
        [6, 6, 'Mixed Fabric'],
        [7, 7, 'Cotton'],
    ] as const) {
        const r = record('dryer', 1, code, 0)
        r[5] = first
        dev.inject(frame('dryer', r))
        assert.equal(state.course, name)
        if (code === 13) assert.equal(state.dry_mode, 'Off')
    }
    drop()
})

test('Timed Dry reports selected standby minutes independently of the active countdown', () => {
    const { dev, state, drop } = setup('dryer')
    const r = record('dryer', 1, 21, 0)
    for (const [index, minutes] of [
        [0, 20],
        [2, 30],
        [3, 40],
        [4, 50],
        [0, 60],
        [0, 80],
        [3, 100],
        [0, 120],
        [2, 150],
        [0, 180],
        [0, 20],
    ]) {
        r[4] = index
        r.writeUInt16BE(minutes, 9)
        r.writeUInt16BE(minutes, 11)
        dev.inject(frame('dryer', r))
        assert.equal(state.time_dry, String(minutes))
        assert.equal(state.remaining_time, 'None')
    }
    r[20] = 7
    dev.inject(frame('dryer', r))
    assert.equal(state.time_dry, 'None')
    r[20] = 21
    r[13] = 2
    r.writeUInt16BE(59, 9)
    dev.inject(frame('dryer', r))
    assert.equal(state.time_dry, 'None')
    assert.equal(state.remaining_time, 59)
    drop()
})
