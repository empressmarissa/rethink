import { MODEL } from './devices/VCEWL2QEUK'
import { validFrame } from './devices/x7_common'
import { identity, type Profile } from './devices/x7_profile'
import type { Device } from './thinq2/device'
import type { ClipPayload } from './thinq2/clip'

// One bounded observation across Wi-Fi reconnects. Only derived numeric fields
// and fixed labels may reach the app log. Never log CLIP messages or device IDs.
export function washerDiagnostics(until: unknown, profile: Profile) {
    if (typeof until !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{3})?Z$/.test(until)) return
    const end = Date.parse(until)
    const start = Date.now()
    if (!(end > start && end - start <= 2 * 60 * 60 * 1000)) return

    let remaining = 4000
    let last: Buffer | undefined
    function active() {
        const now = Date.now()
        if (now < start || now >= end) {
            last = undefined
            remaining = 0
        }
        return remaining > 0
    }
    function log(event: string, fields: object = {}) {
        if (!active()) return
        --remaining
        console.info('washer-trace ' + JSON.stringify({ at: Date.now(), event, ...fields }))
    }
    // Keep only the most recent record in memory. An EC pair can reveal
    // changes during a silent interval that never appeared in HA.
    function status(record: Buffer) {
        const xor: Record<number, number> = {}
        if (last) {
            for (let i = 0; i < record.length; i++) {
                if (record[i] !== last[i]) xor[i] = record[i] ^ last[i]
            }
        }
        last = Buffer.from(record)
        return {
            phase: record[21],
            course: record[20],
            remote: Boolean(record[profile.offset] & MODEL.remote.mask),
            flags: record[profile.offset],
            xor,
        }
    }
    function packet(direction: 'rx' | 'tx', { cmd, data }: ClipPayload) {
        if (!active()) return
        if (
            (cmd !== 'device_packet' && cmd !== 'packet' && cmd !== 'ack') ||
            typeof data !== 'string' ||
            data.length > 8192 ||
            data.length % 2 ||
            !/^[a-f\d]+$/i.test(data)
        )
            return log(direction, { other: true })
        const frame = Buffer.from(data, 'hex')
        const size = frame.length
        if (!validFrame(frame)) return log(direction, { size, invalid: true })
        const envelope = frame[3] === 10
        const type = frame[envelope ? 12 : 3]
        const meta = { size, family: frame[2], type, ack: cmd === 'ack' }
        if (type === 0 && size >= 8) return log(direction, { ...meta, replyTo: frame[4], result: frame[5] })
        if (direction !== 'rx' || frame[2] !== MODEL.family || (type !== 0xeb && type !== 0xec))
            return log(direction, meta)
        const n = MODEL.length
        const bytes = type === 0xec ? 2 * n : n
        const begin = envelope ? 15 : 4
        if (
            size !== begin + bytes + (frame[1] === 255 ? 3 : 2) ||
            (envelope && (frame.readUInt16BE(4) !== size || frame.readUInt16BE(13) !== bytes))
        )
            return log(direction, { ...meta, invalid: true })
        const previous = type === 0xec ? status(frame.subarray(begin, begin + n)) : undefined
        const current = status(frame.subarray(begin + bytes - n, begin + bytes))
        log(direction, { ...meta, previous, current })
    }
    log('enabled', { end })
    return (dev: Device) => {
        if (!active() || dev.meta.modelId !== 'VCEWL2QEUK' || identity(dev) !== profile.id) return
        log('connected')
        const rx = (p: ClipPayload) => packet('rx', p)
        const tx = (p: ClipPayload) => packet('tx', p)
        dev.on('rawPacket', rx)
        dev.on('sendRawPacket', tx)
        dev.once('close', () => {
            dev.off('rawPacket', rx)
            dev.off('sendRawPacket', tx)
            log('disconnected')
        })
    }
}
