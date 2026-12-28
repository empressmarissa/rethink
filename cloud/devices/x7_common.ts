import { allowExtendedType } from '@/util/casting'
import crc16 from '@/util/crc16'
import { Enum } from '@/util/enum'
import type { Connection } from '../homeassistant'
import type { Device as Thinq2Device } from '../thinq2/device'
import type { Metadata } from '../thinq'
import AABBDevice from './aabb_device'
import HADevice from './base'
import X7Controls from './x7_controls'
import type { Choices } from './x7_settings'
import type { Remote } from './x7_profile'

export type Machine = 'washer' | 'dryer'
export type Status = {
    phase: string
    power: 'Off' | 'Sleep' | 'On'
    code: number
    remaining?: number
}

export type Model = {
    key: Machine
    family: number
    length: number
    statuses: string[]
    course: Enum<string>
    observed: readonly string[]
    choices: (code: number) => Choices | undefined
    remote: Remote
    active: string[]
    panelFields: number[]
    errorOffset?: number
    delay?: { wire: number; min: number; max: number; valid: (hours: number) => boolean }
    powerOn: () => Buffer
    start: (code: number, delay: number) => Buffer
    resume: () => Buffer
    readings: Record<
        string,
        { name: string; icon: string; unit?: 'min'; options?: string[]; read: (r: Buffer) => string | undefined }
    >
}

export const STATUS_REQUEST = Buffer.from('F0ED1121010000001800', 'hex')

function validFrame(data: Buffer) {
    if (data.length < 6 || data[0] !== 0xaa || data[data.length - 1] !== 0xbb) return false
    if (data[1] === 0xff)
        return (
            data.length >= 18 &&
            data[3] === 10 &&
            data.readUInt16BE(4) === data.length &&
            crc16(data.subarray(0, -1)) === 0
        )
    return (
        data[1] === data.length &&
        ((data.subarray(0, -2).reduce((a, b) => a + b, 0) & 255) ^ 0x55) === data[data.length - 2]
    )
}

// These models agree on the framing and the four basic HA entities. A record's
// offsets and flags depend on the appliance, even among related X7 models.
export default abstract class X7Device extends AABBDevice {
    readonly ignoreReplayedCommands = true
    private readonly controls?: X7Controls
    constructor(
        HA: Connection,
        thinq: Thinq2Device,
        meta: Metadata,
        readonly model: Model,
    ) {
        super(HA, thinq, true)
        const washer = model.key === 'washer'
        if (String(meta.deviceType) !== (washer ? '201' : '202')) return
        const controls = process.env.RETHINK_X7_CONTROLS === '1'
        const extended = controls && process.env.RETHINK_X7_EXTENDED === '1'
        if (!extended) model.course = new Enum(model.course.entries.filter(([name]) => model.observed.includes(name)))
        if (controls) this.controls = new X7Controls(this, extended)
        this.setConfig(
            allowExtendedType({
                ...HADevice.config(meta, { name: washer ? 'LG Washer' : 'LG Dryer' }),
                components: {
                    ...Object.fromEntries(
                        Object.entries(model.readings ?? {}).map(([field, { name, icon, options, unit }]) => [
                            field,
                            {
                                platform: options || unit ? 'sensor' : 'binary_sensor',
                                name,
                                icon,
                                unique_id: '$deviceid-' + field,
                                state_topic: '$this/' + field,
                                ...(options ? { device_class: 'enum', options } : {}),
                                ...(unit ? { device_class: 'duration', unit_of_measurement: unit } : {}),
                            },
                        ]),
                    ),
                    ...this.controls?.components(),
                    power: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-power',
                        state_topic: '$this/power',
                        name: 'Power',
                        icon: washer ? 'mdi:washing-machine' : 'mdi:tumble-dryer',
                        device_class: 'running',
                    },
                    status: {
                        platform: 'sensor',
                        unique_id: '$deviceid-status',
                        state_topic: '$this/status',
                        name: 'Status',
                        icon: 'mdi:state-machine',
                        device_class: 'enum',
                        options: model.statuses,
                    },
                    course: {
                        platform: 'sensor',
                        unique_id: '$deviceid-course',
                        state_topic: '$this/course',
                        name: 'Course',
                        icon: 'mdi:pin-outline',
                        device_class: 'enum',
                        options: model.course.options,
                    },
                    remaining_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-remaining_time',
                        state_topic: '$this/remaining_time',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                        name: 'Remaining time',
                    },
                },
            }),
        )
    }

    start() {
        if (this.controls) this.controls.start()
        else if (this.config) this.requestStatus()
    }

    requestStatus(query = STATUS_REQUEST) {
        this.send(query)
    }

    drop() {
        this.controls?.drop()
        super.drop()
    }

    publishConfig() {
        if (this.controls) {
            this.publishCache.clear()
            this.controls.render()
        }
        super.publishConfig()
    }

    setProperty(prop: string, value: string) {
        this.controls?.setProperty(prop, value)
    }

    onData(data: Buffer) {
        if (!this.config) return
        const type = data[3] === 10 ? data[12] : data[3]
        if (!validFrame(data)) {
            if (type === 0xeb || type === 0xec) this.controls?.invalidate()
            return
        }
        // AABBDevice.unframe leaves one checksum byte on long frames.
        const inner = data.subarray(2, data[1] === 255 ? -3 : -2)
        if (
            (type === 0xeb || type === 0xec) &&
            inner[1] === 10 &&
            (inner.length < 13 || inner.readUInt16BE(2) !== data.length || inner.readUInt16BE(11) !== inner.length - 13)
        )
            return this.controls?.invalidate()
        this.processAABB(inner)
    }

    processAABB(buf: Buffer) {
        const { family, length } = this.model
        const valid =
            this.processEnvelopedStatus(buf, family, length, this.processStatus) ||
            this.processCommonStatus(buf, family, length, this.processStatus)
        this.controls?.frame(buf, buf[1] === 10 ? buf[10] : buf[1], valid)
    }

    protected abstract decode(record: Buffer): Status | undefined

    private processStatus(record: Buffer) {
        const state = this.decode(record)
        if (!state) return this.controls?.invalidate()
        if (this.controls) this.controls.report(record, state)
        else this.publishStatus(state, record)
    }

    publishStatus(state?: Status, record?: Buffer) {
        // Report actual device values, never staged selections or stale records.
        const current = state?.power === 'On' && !['End', 'Error'].includes(state.phase) ? record : undefined
        for (const [field, reading] of Object.entries(this.model.readings ?? {})) {
            this.publishProperty(field, current ? reading.read(current) : undefined)
        }
        this.publishProperty('power', state ? (state.power === 'On' ? 'ON' : 'OFF') : undefined)
        this.publishProperty('status', state?.phase)
        this.publishProperty('course', state?.code ? this.model.course.map(state.code) : undefined)
        this.publishProperty('remaining_time', state?.remaining)
    }
}
