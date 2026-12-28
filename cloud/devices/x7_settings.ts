import type { Model } from './x7_common'

// A setting can have different encodings for writes and status reports.
// The model owns both tables, including the link to its reported entity.
type Values = Record<number, string>
export type Field = { label: string; values: Values; wire: number; width?: 2; reading?: string }
export type Choices = Record<string, Field>
export type Selections = Record<string, string>
export const toggle = { 0: 'Off', 1: 'On' }

export function supported(model: Model, code: number) {
    return model.course.map(code) !== undefined && model.choices(code) !== undefined
}

export function controls(model: Model, extended: boolean) {
    const { course } = model
    const result: Record<string, { label: string; options: string[] }> = {}
    result.course = {
        label: 'Course',
        options: ['Automatic', ...course.options.filter((name) => supported(model, course.unmap(name)!))],
    }
    if (extended)
        for (const name of result.course.options.slice(1)) {
            const id = course.unmap(name)!
            for (const [k, v] of Object.entries(model.choices(id)!)) {
                const current = (result[k] ??= { label: v.label, options: ['Automatic'] })
                for (const name of Object.values(v.values))
                    if (!current.options.includes(name)) current.options.push(name)
            }
        }
    return result
}
export function apply(model: Model, code: number, selected: Selections, extended: boolean) {
    if (!supported(model, code)) throw Error('Unsupported programme')
    const fields = [[10, code]]
    const options = model.choices(code)!
    for (const [id, label] of Object.entries(selected)) {
        if (label === 'Automatic' || id === 'course') continue
        if (!extended || !Object.prototype.hasOwnProperty.call(options, id))
            throw Error('Option unavailable on ' + model.course.map(code))
        const opt = options[id]
        const match = Object.entries(opt.values).find(([, name]) => name === label)
        if (!match) throw Error('Check ' + opt.label)
        const n = Number(match[0])
        fields.push(opt.width === 2 ? word(opt.wire, n) : [opt.wire, n])
    }
    if (model.delay) fields.push(word(model.delay.wire, 0))
    return write(fields)
}

// A field-write echo can reject individual fields. A positive echo is not
// evidence of a phase change. Wait for an actual status report.
export function rejectedFields(inner: Buffer) {
    const failed: number[] = []
    if (!inner.subarray(1, 6).equals(Buffer.from('e6000201ff', 'hex'))) return failed
    const n = inner[6]
    if (!n || n > 16 || inner.length < 7 + 2 * n) return failed
    for (let i = 0; i < n; i++) {
        const [field, status] = inner.subarray(7 + 2 * i, 9 + 2 * i)
        if (![0, 16, 17].includes(status)) failed.push(field)
    }
    return failed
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
export function operation(model: Model, op: Exclude<Operation, 'apply_settings'>, code: number, delay = 0) {
    switch (op) {
        case 'power_on':
            return model.powerOn()
        case 'power_off':
            return write([[2, 0]])
        case 'wake':
            return Buffer.from('f02a0100', 'hex')
        case 'pause':
            return write([[3, 2]])
        case 'resume':
            return model.resume()
        case 'start':
            if (!supported(model, code)) throw Error('Unsupported programme')
            if (delay !== 0 && !model.delay?.valid(delay)) throw Error('Unsupported delay')
            return model.start(code, delay)
    }
}
