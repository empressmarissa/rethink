import { Enum } from '@/util/enum'
import { RINSES, SPINS, TEMPERATURES } from './washer_common'
import type { Machine } from './x7_common'

// Optional programme tables from related firmware. Keep the panel-tested
// courses in each device handler. Unrecognised or maintenance courses cannot
// be started through the controls.
const extra: Record<Machine, Record<string, number>> = {
    washer: {
        'Eco 40-60': 0x13,
        'TurboWash 39': 0x7a,
        'Mixed Fabric': 0x2b,
        Delicates: 0x16,
        'Spin Only': 0x4e,
        'Rinse+Spin': 0x37,
        Towels: 0x54,
        'Easy Care': 0x1d,
        Duvet: 0x1b,
        'Allergy care': 4,
        Activewear: 0x4f,
        'Microplastic care': 136,
        'Cold wash': 17,
        'Rainy days': 106,
        'Silent wash': 66,
        'Baby steam care': 7,
        'Sleeve hems and collars': 169,
        'Bed sheets': 129,
        'Down jacket': 115,
    },
    dryer: {
        Eco: 25,
        'Mixed Fabric': 6,
        'Easy Care': 5,
        Wool: 11,
        Activewear: 8,
        Towels: 2,
        'Allergy care': 16,
        'Timed dry': 21,
        TurboDry: 38,
    },
}

export function extendedCourses(key: Machine, course: Enum<string>) {
    return Enum.of({ ...course.toCodes(), ...extra[key] })
}

type Values = Record<number, string>
type Field = { label: string; values: Values; wire: number; width: number }
export type Selections = Record<string, string>
const table = (values: [number, string][]): Values => Object.fromEntries(values)
// Candidate settings follow the VCE contributor's programme tables and
// SDH_GVX5_6211 field IDs. Leave unspecified options to the appliance.

// Reuse the matching labels only. The VCE write table encodes Cold as 9
// rather than the monitoring table's 1. Validate writes on each firmware.
const temperatures = [1, 2, 3, 4, 6, 7].map((n): [number, string] => [n === 1 ? 9 : n, TEMPERATURES.map(n)!])
const spin = [1, 2, 5, 7, 9, 10].map((n): [number, string] => [n, SPINS.map(n)!])
const rinse = { ...table([1, 2, 3].map((n) => [n, RINSES.map(n)!])), 4: 'Rinse & Hold', 5: 'Rinse+ & Hold' }
const toggle = { 0: 'Off', 1: 'On' }
const washLimits: Record<number, [number, number, string]> = {
    // F4X70**T*B manual pp. 25–30. Max adjustable temperature (0 = fixed),
    // max spin index, optional Steam / TurboWash / Pre Wash. Mandatory
    // options are left to the firmware, never submitted as toggles.
    46: [95, 10, 'stp'],
    114: [60, 10, 's'],
    19: [0, 10, 'tp'],
    122: [60, 10, 'sp'],
    43: [60, 10, 'stp'],
    75: [40, 10, ''],
    22: [40, 5, 't'],
    29: [60, 10, 'stp'],
    94: [40, 5, ''],
    136: [40, 10, ''],
    79: [40, 5, 't'],
    4: [0, 10, ''],
    17: [0, 10, 'p'],
    55: [0, 10, ''],
    78: [0, 10, ''],
    106: [95, 10, 'stp'],
    84: [95, 10, 'stp'],
    27: [40, 7, 't'],
    66: [60, 7, 'st'],
    7: [0, 7, ''],
    169: [0, 10, 'stp'],
    129: [40, 7, 't'],
    115: [40, 7, ''],
}
// RHX7010T*B manual pp. 21–28. Only adjustable settings have a
// selector. Dry level labels and wire values differ from US dryers.
const dryChoices = [28, 7, 25, 38, 6, 5, 11, 21, 8, 16, 2]
export function choices(key: Machine, code: number) {
    const fields: Record<string, Field> = {}
    function field(id: string, label: string, values: Values, wire: number, width = 1) {
        fields[id] = { label, values, wire, width }
    }
    if (key === 'washer') {
        const limits = washLimits[code]
        if (!Array.isArray(limits)) return fields
        const [max, speed, flags] = limits
        const available = temperatures.filter(([id, label]) => max && (id === 9 ? code !== 75 : parseInt(label) <= max))
        if (available.length) field('temp', 'Water temperature', table(available), 31)
        field('spin', 'Spin', table(spin.filter(([id]) => id <= speed && (id !== 1 || ![75, 122].includes(code)))), 33)
        if (![55, 78].includes(code)) {
            field('soil', 'Soil level', { 1: 'Light', 3: 'Medium', 5: 'Heavy' }, 30)
            field('rinse', 'Rinse', rinse, 32)
        }
        if (flags.includes('s')) field('steam', 'Steam', toggle, 62)
        if (flags.includes('t')) field('turbo', 'TurboWash', toggle, 53)
        if (flags.includes('p')) field('prewash', 'Prewash', toggle, 52)
    } else if (dryChoices.includes(code)) {
        if ([25, 6, 5].includes(code)) field('mode', 'Dry mode', { 2: 'Efficiency', 3: 'Turbo' }, 31)
        if ([7, 25, 6, 5].includes(code)) {
            field(
                'dry_level',
                'Dry level',
                code === 5 ? { 1: 'Iron', 3: 'Cupboard' } : { 1: 'Iron', 3: 'Cupboard', 5: 'Extra' },
                30,
            )
            field('damp', 'Damp alert', toggle, 52)
        }
        field('wrinkle_care', 'Anti crease', toggle, 15)
        if (code === 21)
            field(
                'time_dry',
                'Timed dry',
                table(Array.from({ length: 17 }, (_, i) => [20 + 10 * i, 20 + 10 * i + ' min'])),
                112,
                2,
            )
    }
    return fields
}

export function supported(key: Machine, code: number, course: Enum<string>) {
    return course.map(code) !== undefined && (key === 'washer' ? !!washLimits[code] : dryChoices.includes(code))
}
export function controls(key: Machine, course: Enum<string>, extended: boolean) {
    const result: Record<string, { label: string; options: string[] }> = {}
    result.course = {
        label: 'Course',
        options: ['Automatic', ...course.options.filter((name) => supported(key, course.unmap(name)!, course))],
    }
    if (extended)
        for (const name of result.course.options.slice(1)) {
            const id = course.unmap(name)!
            for (const [k, v] of Object.entries(choices(key, id))) {
                const current = (result[k] ??= { label: v.label, options: ['Automatic'] })
                for (const name of Object.values(v.values))
                    if (!current.options.includes(name)) current.options.push(name)
            }
        }
    return result
}
export function apply(key: Machine, code: number, selected: Selections, course: Enum<string>, extended: boolean) {
    if (!supported(key, code, course)) throw Error('Unsupported programme')
    const fields = [[10, code]]
    const options = choices(key, code)
    for (const [id, label] of Object.entries(selected)) {
        if (label === 'Automatic' || id === 'course') continue
        if (!extended || !Object.prototype.hasOwnProperty.call(options, id))
            throw Error('Option unavailable on ' + course.map(code))
        const opt = options[id]
        const match = Object.entries(opt.values).find(([, name]) => name === label)
        if (!match) throw Error('Check ' + opt.label)
        const n = Number(match[0])
        fields.push(opt.width === 2 ? word(opt.wire, n) : [opt.wire, n])
    }
    if (key === 'washer') fields.push(word(127, 0))
    return write(fields)
}

// A field-write echo can reject individual fields. A positive echo is not
// evidence of a phase change. Wait for an actual status report.
export function rejected(inner: Buffer) {
    if (!inner.subarray(1, 6).equals(Buffer.from('e6000201ff', 'hex'))) return false
    const n = inner[6]
    if (!n || n > 16 || inner.length < 7 + 2 * n) return false
    for (let i = 0; i < n; i++) if (![0, 16, 17].includes(inner[8 + i * 2])) return true
    return false
}

export const operations = ['power_on', 'power_off', 'wake', 'apply_settings', 'start', 'pause', 'resume'] as const
export type Operation = (typeof operations)[number]
export const names: Record<Operation, string> = {
    power_on: 'Power on',
    power_off: 'Power off',
    wake: 'Wake',
    apply_settings: 'Apply settings',
    start: 'Start',
    pause: 'Pause',
    resume: 'Resume',
}
export const write = (fields: number[][]) => Buffer.from([0xf0, 0xe5, 0, 2, 1, 255, fields.length, ...fields.flat()])
export const word = (field: number, n: number) => [field, n >> 8, n & 255]
export function operation(key: Machine, op: Exclude<Operation, 'apply_settings'>, code: number, delay = 0) {
    const washer = key === 'washer'
    switch (op) {
        case 'power_on':
            return washer ? Buffer.from('f0a10100', 'hex') : write([[2, 1]])
        case 'power_off':
            return write([[2, 0]])
        case 'wake':
            return Buffer.from('f02a0100', 'hex')
        case 'pause':
            return write([[3, 2]])
        case 'resume':
            return write(
                washer
                    ? [
                          [68, 0],
                          [3, 3],
                      ]
                    : [[3, 3]],
            )
        case 'start':
            if (delay !== 0 && (!washer || !Number.isInteger(delay) || delay < 3 || delay > 19))
                throw Error('Unsupported delay')
            return write(
                washer
                    ? delay
                        ? [[10, code], word(127, delay * 60), [3, 1]]
                        : [[3, 1]]
                    : [
                          [10, code],
                          [3, 1],
                      ],
            )
    }
}
