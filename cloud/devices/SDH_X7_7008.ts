import { Enum } from '@/util/enum'
import type { Connection } from '../homeassistant'
import type { Device as Thinq2Device } from '../thinq2/device'
import type { Metadata } from '../thinq'
import { STATES_UP } from './dryer_common'
import X7Device, { type Status } from './x7_common'

// RHX7010TBB. The 51-byte record starts with zero. Its panel programme
// is at byte 20, unlike byte 5 on BDH_D30007_US.
const RECORD_LENGTH = 51
const DELAY_OFFSET = 7
const REMAIN_TIME_OFFSET = 9
const STATE_OFFSET = 13
const COURSE_OFFSET = 20
const FLAGS_OFFSET = 26
const FLAG_SLEEP = 0x02
const FLAG_DELAYED = 0x08
const POWER_OFFSET = 27
const POWER_ON = 0x80

// The Cotton level loop is Cupboard, Extra, Iron, Cupboard. Mixed
// Fabric alternates between Turbo and Efficiency. Dryers using the
// shared US DRY_LEVELS labels report different numbers.
const LEVEL = Enum.of({ Iron: 1, Cupboard: 3, Extra: 5 })
const MODE = Enum.of({ Efficiency: 2, Turbo: 3 })

const COURSE = Enum.of({
    'Mixed Fabric': 6,
    'Timed Dry': 21,
    TurboDry: 38, // rec[5] is 58 here, but the selected course at rec[20] is 38.
    Cotton: 7,
    'AI Dry': 28,
})

export default class Device extends X7Device {
    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        super(HA, thinq, meta, {
            key: 'dryer',
            family: 0x30,
            length: RECORD_LENGTH,
            statuses: [...STATES_UP.options, 'Sleep'],
            course: COURSE,
            readings: {
                dry_level: {
                    name: 'Dry level',
                    icon: 'mdi:water-percent',
                    options: LEVEL.options,
                    read: (r) => LEVEL.map(r[1]),
                },
                dry_mode: {
                    name: 'Dry mode',
                    icon: 'mdi:tumble-dryer',
                    options: MODE.options,
                    read: (r) => MODE.map(r[2]),
                },
                damp_alert: { name: 'Damp alert', icon: 'mdi:water-alert', read: (r) => (r[24] & 0x40 ? 'ON' : 'OFF') },
                wrinkle_care: { name: 'Anti crease', icon: 'mdi:hanger', read: (r) => (r[24] & 0x08 ? 'ON' : 'OFF') },
            },
        })
    }
    protected decode(record: Buffer): Status | undefined {
        const status = STATES_UP.map(record[STATE_OFFSET])
        if (!status || record[0] !== 0 || (status !== 'Off' && !(record[POWER_OFFSET] & POWER_ON))) return
        if (status === 'Off') {
            const power = record[FLAGS_OFFSET] & FLAG_SLEEP ? 'Sleep' : 'Off'
            return { phase: power, power, code: 0 }
        }
        const phase = status === 'Standby' && record[FLAGS_OFFSET] & FLAG_DELAYED ? 'Delayed' : status
        const minutes = record.readUInt16BE(phase === 'Delayed' ? DELAY_OFFSET : REMAIN_TIME_OFFSET)
        if (minutes > 24 * 60) return
        // AI Dry can reach End with one minute still in the timer field.
        const hidden = ['Standby', 'Detecting', 'Error', 'End'].includes(phase)
        return { phase, power: 'On', code: record[COURSE_OFFSET], remaining: hidden ? undefined : minutes }
    }
}
