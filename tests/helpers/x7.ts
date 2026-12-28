import { randomUUID } from 'node:crypto'
import Bridge from '@/cloud/ha_bridge'
import type { Machine } from '@/cloud/devices/x7_common'
import { MockHAConnection, MockThinq2Device } from '@/tests/helpers/mocks'
import crc16 from '@/util/crc16'

const models = {
    washer: { id: 'VCEWL2QEUK', type: '201', retail: 'F4X7011TBB', length: 71, family: 0x20 },
    dryer: { id: 'SDH_X7_7008', type: '202', retail: 'RHX7010TBB', length: 51, family: 0x30 },
}

// Synthetic records from panel observations. No device IDs or raw user traffic.
export function record(key: Machine, step: number, code: number, minutes: number, remote = false) {
    const r = Buffer.alloc(models[key].length)
    r[20] = code
    if (key === 'washer') {
        r[5] = code
        r[21] = step
        r.writeUInt16BE(minutes, 13)
        if (remote) r[40] = 0x10
    } else {
        r[13] = step
        r[27] = step ? 0x80 : 0
        r.writeUInt16BE(minutes, 9)
        if (remote) r[26] = 0x40
    }
    return r
}

export function frame(key: Machine, current: Buffer, previous?: Buffer) {
    const data = previous ? Buffer.concat([previous, current]) : current
    const f = Buffer.alloc(18 + data.length)
    f.set([0xaa, 255, models[key].family, 10])
    f.writeUInt16BE(f.length, 4)
    f[12] = previous ? 0xec : 0xeb
    f.writeUInt16BE(data.length, 13)
    f.set(data, 15)
    f.writeUInt16BE(crc16(f.subarray(0, -3)), f.length - 3)
    f[f.length - 1] = 0xbb
    return f
}

export function setup(key: Machine, id: string = randomUUID(), deviceType = models[key].type) {
    const ha = new MockHAConnection()
    const bridge = new Bridge(ha.asConnection())
    const spec = models[key]
    const dev = new MockThinq2Device(id, { modelId: spec.id, modelName: spec.retail, deviceType })
    bridge.newDevice(dev)
    const info = ha.devices[id]
    const status = (step: number, code = key === 'dryer' ? 28 : 46, minutes = 85, remote = false) =>
        dev.inject(frame(key, record(key, step, code, minutes, remote)))
    return { ha, dev, info, state: info?.properties, status, drop: () => dev.emit('close') }
}
