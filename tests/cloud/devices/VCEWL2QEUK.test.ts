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

test('F4X7011TBB Cotton reports panel settings separately from write indices', () => {
    const { dev, state, drop } = setup('washer')
    const cotton = record('washer', 1, 46, 0)
    cotton.set([3, 3, 14, 9], 1)
    cotton[27] = 1
    const report = () => dev.inject(frame('washer', cotton))
    report()
    assert.equal(state.temp, '40 °C')
    assert.equal(state.spin, '1400 rpm')
    assert.equal(state.rinse, 'Rinse')
    assert.equal(state.soil, 'Medium')
    for (const [index, field, values, labels] of [
        [2, 'temp', [5, 6, 8, 1, 2, 3], ['60 °C', '95 °C', 'Cold', '20 °C', '30 °C', '40 °C']],
        [4, 'spin', [12, 1, 4, 6, 8, 9], ['No spin', '400 rpm', '800 rpm', '1000 rpm', '1200 rpm', '1400 rpm']],
        [1, 'soil', [5, 1, 3], ['Heavy', 'Light', 'Medium']],
        [27, 'rinse', [2, 3, 4, 5, 0, 1], ['Rinse+', 'Rinse++', 'Rinse & Hold', 'Rinse+ & Hold', 'No rinse', 'Rinse']],
    ] as const) {
        values.forEach((value, i) => {
            cotton[index] = value
            if (index === 27) cotton[3] = [15, 16, 18, 19, 0, 14][i]
            report()
            assert.equal(state[field], labels[i])
        })
    }
    cotton[34] = 32
    cotton[4] = 6
    report()
    assert.equal(state.turbo_wash, 'ON')
    assert.equal(state.spin, '1000 rpm')
    cotton[34] = 64
    report()
    assert.equal(state.turbo_wash, 'OFF')
    assert.equal(state.pre_wash, 'ON')
    cotton[34] = 0
    cotton[35] = 16
    cotton[2] = 5
    report()
    assert.equal(state.steam, 'ON')
    assert.equal(state.temp, '60 °C')
    cotton[21] = 0
    report()
    assert.equal(state.temp, 'None')
    assert.equal(state.steam, 'None')
    drop()
})
