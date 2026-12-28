import type { ComponentInfo } from '../homeassistant'
import type X7Device from './x7_common'
import type { Machine, Model, Status } from './x7_common'
import {
    apply,
    controls,
    names,
    operation,
    operations,
    rejectedFields,
    supported,
    type Operation,
    type Selections,
} from './x7_settings'
import { check, identity, memory, type Check, type History, type Profile, type Store } from './x7_profile'

const sleep = ['Off', 'Sleep']
const MAX_AGE = 45000
const DISPLAY_AGE = 300000
const EXTRA_REQUEST = Buffer.from('F0ED112101000000180411120000', 'hex')

export function transition(model: Model, previous: string | undefined, phase: string) {
    if (!previous || previous === phase) return
    if (phase === 'Error') return 'Error reported'
    if (
        phase === 'End' &&
        (model.active.includes(previous) || ['Cooling', 'Wrinkle care', 'Allergy care'].includes(previous))
    )
        return 'End reported'
}

// Like RV13D4ASJW_D_US, stage target_* fields in memory. Apply changes
// separately because these models accept a field write without starting.
// Never send Remote Start, infer it from power or restore it from history.
export default class X7Controls {
    static store: Store = memory
    private readonly key: Machine
    private readonly fields: ReturnType<typeof controls>
    private readonly profileId: string
    private readonly history: History
    private readonly connectedAt = Date.now()
    private timer?: NodeJS.Timeout
    private sampleUntil = 0
    private lastSample?: string
    private profile?: Profile
    private verification?: Check
    private selected: Selections = {}
    private delay = 0
    private invalidSelection = false
    private state?: Status
    private record?: Buffer
    private seq = 0
    private updated = -Infinity
    private lastQuery = -Infinity
    private alternate = false
    private answered = false
    private pending?: {
        op: Operation
        code: number
        until: number
        requested?: Selections
        mismatch?: string
        matchedAt?: number
    }
    private nextWrite = 0
    private result = 'Ready'

    constructor(
        private readonly dev: X7Device,
        private readonly extended: boolean,
    ) {
        this.key = dev.model.key
        this.fields = controls(dev.model, extended)
        this.profileId = identity(dev.thinq)
        const { profile, history } = X7Controls.store.load(this.key, this.profileId)
        if (profile?.id === this.profileId && this.dev.model.remote.offsets.includes(profile.offset))
            this.profile = profile
        this.history = { ...history }
        this.reset()
        for (const [id, field] of Object.entries(this.fields)) if (id !== 'course') field.options = ['Automatic']
    }

    components() {
        const result: Record<string, ComponentInfo & Record<string, unknown>> = {}
        function add(id: string, platform: string, name: string, extra: Record<string, unknown> = {}) {
            result[id] = {
                platform,
                name,
                unique_id: '$deviceid-' + id,
                ...(platform === 'button' ? {} : { state_topic: '$this/' + id }),
                ...extra,
            }
        }
        add('remote_start', 'binary_sensor', 'Remote start', { icon: 'mdi:remote' })
        add('connection', 'sensor', 'Connection', {
            device_class: 'enum',
            options: ['Connected', 'Quiet'],
            entity_category: 'diagnostic',
        })
        add('last_power', 'sensor', 'Last reported power', { device_class: 'enum', options: ['On', 'Off', 'Sleep'] })
        add('last_report', 'sensor', 'Last report', { device_class: 'timestamp', entity_category: 'diagnostic' })
        add('last_alert', 'sensor', 'Last cycle alert', {
            device_class: 'enum',
            options: ['End reported', 'Error reported'],
        })
        add('alert_time', 'sensor', 'Last cycle alert time', { device_class: 'timestamp' })
        add('result', 'sensor', 'Command status', { entity_category: 'diagnostic' })
        add('verification', 'sensor', 'Remote start verification', { entity_category: 'diagnostic' })
        if (this.extended && this.dev.model.errorOffset !== undefined)
            add('error_code', 'sensor', 'Error code', { entity_category: 'diagnostic' })
        for (const [id, { label, options }] of Object.entries(this.fields)) {
            add('target_' + id, 'select', 'Target ' + label.toLowerCase(), {
                options,
                command_topic: '$this/target_' + id + '/set',
            })
        }
        if (this.dev.model.delay && this.extended)
            add('delay', 'number', 'Delay end', {
                command_topic: '$this/delay/set',
                unit_of_measurement: 'h',
                min: 0,
                max: this.dev.model.delay.max,
                step: 1,
                mode: 'box',
            })
        const buttons = { ...names, refresh: 'Request status', verify: 'Check remote start', reset: 'Reset selections' }
        for (const [id, name] of Object.entries(buttons)) {
            add(id, 'button', name, {
                command_topic: '$this/' + id + '/set',
                payload_press: 'PRESS',
                ...(id === 'verify' || id === 'refresh' ? { entity_category: 'config' } : {}),
                availability_mode: 'all',
                availability: [
                    { topic: '$rethink/availability' },
                    { topic: '$this/availability' },
                    { topic: '$this/ready_' + id },
                ],
            })
        }
        return result
    }

    start() {
        this.query()
        this.timer = setInterval(() => {
            const now = Date.now()
            this.render(now)
            const interval = this.state?.power === 'On' ? 30000 : 120000
            if (now - this.updated >= interval && now - this.lastQuery >= interval) this.query()
        }, 1000)
        this.timer.unref()
    }
    drop() {
        clearInterval(this.timer)
    }
    private query() {
        const now = Date.now()
        if (now - this.lastQuery < 4500) return
        if (!this.answered && Number.isFinite(this.lastQuery)) this.alternate = !this.alternate
        this.lastQuery = now
        this.dev.requestStatus(this.alternate ? EXTRA_REQUEST : undefined)
    }
    frame(inner: Buffer, type: number, valid: boolean) {
        if (type === 0xeb || type === 0xec) {
            if (!valid) this.invalidate()
            else if (type === 0xeb && Date.now() - this.lastQuery < 10000) this.answered = true
        } else if (inner[0] === this.dev.model.family && this.pending) {
            const failed = rejectedFields(inner)
            if (!failed.length) return
            // A multi-field request can be partially accepted. Do not retry
            // or report success for every field based on the course alone.
            const req = this.pending
            const labels: string[] = []
            if (req.requested) {
                this.invalidSelection = true
                if (failed.includes(10)) labels.push('Course')
                for (const [id, field] of Object.entries(this.dev.model.choices(req.code) ?? {}))
                    if (req.requested[id] && req.requested[id] !== 'Automatic' && failed.includes(field.wire))
                        labels.push(field.label)
                if (this.dev.model.delay && failed.includes(this.dev.model.delay.wire)) labels.push('Delay end')
            }
            this.pending = undefined
            this.result = labels.length
                ? 'Check panel, then reset. Rejected: ' + labels.join(', ')
                : 'Request rejected. Check the panel'
            this.render()
        }
    }
    invalidate() {
        this.sampleUntil = 0
        this.seq++
        this.updated = -Infinity
        this.state = this.record = this.pending = this.verification = undefined
        this.result = 'Unexpected status. Check the panel'
        this.reset()
        this.render()
    }
    private save() {
        try {
            X7Controls.store.save(this.key, this.profileId, this.profile, this.history)
        } catch {
            this.result = 'Could not save local state'
        }
    }

    report(record: Buffer, state: Status) {
        const now = Date.now()
        const previous = now - this.updated < DISPLAY_AGE ? this.state : undefined
        if (previous?.code !== state.code || state.phase !== 'Standby') {
            this.reset()
            this.verification = undefined
        }
        this.seq++
        this.record = Buffer.from(record)
        this.updated = now
        this.state = state
        this.sample(now)
        const alert = transition(this.dev.model, previous?.phase, state.phase)
        const changed = state.power !== this.history.last_power
        this.history.last_power = state.power
        this.history.last_report = new Date(now).toISOString()
        if (alert) {
            this.history.last_alert = alert
            this.history.alert_time = this.history.last_report
        }
        if (changed || alert) this.save()
        const req = this.pending
        if (req && now <= req.until) {
            if (!this.confirmed(req.op, req.code, state)) {
                req.matchedAt = undefined
                req.mismatch = undefined
            } else if (
                req.requested &&
                Object.entries(req.requested).some(([id, v]) => id !== 'course' && v !== 'Automatic')
            ) {
                // A dryer dial change can send the previous options with the
                // new course, then a second record about a second later.
                req.mismatch = this.differences(req.requested, req.code, record)
                if (req.mismatch) req.matchedAt = undefined
                else req.matchedAt ??= now
            } else {
                this.result = req.requested
                    ? 'Course reported. Check each option on the panel'
                    : names[req.op] + ' confirmed by appliance'
                this.pending = undefined
            }
        }
        this.render(now)
    }
    private differences(requested: Selections, code: number, record: Buffer) {
        const fields = this.dev.model.choices(code)!
        const unmatched: string[] = []
        for (const [id, label] of Object.entries(requested)) {
            if (id === 'course' || label === 'Automatic') continue
            const reading = this.dev.model.readings[fields[id].reading ?? id]
            const expected = label === 'On' || label === 'Off' ? label.toUpperCase() : label
            const value = reading?.read(record)
            if (value === undefined || (reading.unit ? value + ' ' + reading.unit : value) !== expected)
                unmatched.push(this.fields[id].label)
        }
        return unmatched.length ? unmatched.join(', ') : undefined
    }
    private confirmed(op: Operation, code: number, { phase, code: current }: Status) {
        switch (op) {
            case 'power_on':
            case 'wake':
                return phase === 'Standby'
            case 'power_off':
                return sleep.includes(phase)
            case 'pause':
                return phase === 'Paused'
            case 'resume':
            case 'start':
                return this.dev.model.active.includes(phase) || phase === 'Delayed'
            case 'apply_settings':
                return phase === 'Standby' && current === code
        }
    }
    private remoteStart() {
        if (this.record && this.profile) return Boolean(this.record[this.profile.offset] & this.dev.model.remote.mask)
    }
    private available(now: number): Operation[] {
        if (this.pending || this.verification || now < this.nextWrite || now < this.updated) return []
        const state = this.state
        if (!state) {
            // Sleeping devices can reconnect without sending status. No cycle
            // operation ever relies on a previous connection's power state.
            return this.seq === 0 &&
                this.profile &&
                Number.isFinite(this.lastQuery) &&
                now - this.connectedAt >= 15000 &&
                sleep.includes(this.history.last_power ?? '')
                ? ['power_on']
                : []
        }
        if (sleep.includes(state.phase)) return ['power_on', 'wake']
        if (now - this.updated > MAX_AGE) return []
        const known = supported(this.dev.model, state.code)
        if (state.phase === 'Standby') {
            const allowed: Operation[] = ['power_off']
            if (this.remoteStart() && !this.invalidSelection) {
                if (this.selected.course !== 'Automatic') allowed.push('apply_settings')
                if (known && Object.values(this.selected).every((v) => v === 'Automatic')) allowed.push('start')
            }
            return allowed
        }
        if (!this.remoteStart() || !known) return []
        if (this.dev.model.active.includes(state.phase)) return ['pause']
        return state.phase === 'Paused' ? ['resume'] : []
    }
    private canVerify(now: number) {
        return (
            !this.pending &&
            this.state?.phase === 'Standby' &&
            !!this.state.code &&
            now - this.updated >= 0 &&
            now - this.updated <= MAX_AGE
        )
    }
    render(now = Date.now()) {
        if (this.verification && now > this.verification.until) this.verification = undefined
        const req = this.pending
        if (
            req?.matchedAt !== undefined &&
            now - req.matchedAt >= 2000 &&
            req.matchedAt + 2000 <= req.until &&
            now - this.updated <= MAX_AGE
        ) {
            this.result = 'Course and requested settings match the appliance'
            this.pending = undefined
        }
        if (this.pending && now > this.pending.until) {
            if (this.pending.requested) this.invalidSelection = true
            this.result = this.pending.mismatch
                ? 'Check panel, then reset. Unconfirmed: ' + this.pending.mismatch
                : 'No confirmation. Check the panel before another request'
            this.pending = undefined
        }
        const allowed = this.available(now)
        const live = now - this.updated < DISPLAY_AGE && now >= this.updated ? this.state : undefined
        const remoteOn = live ? this.remoteStart() : undefined
        this.dev.publishStatus(live, this.record)
        this.dev.publishProperty('connection', live ? 'Connected' : 'Quiet')
        this.dev.publishProperty('remote_start', remoteOn === undefined ? undefined : remoteOn ? 'ON' : 'OFF')
        for (const field of ['last_power', 'last_report', 'last_alert', 'alert_time'] as const)
            this.dev.publishProperty(field, this.history[field])
        this.dev.publishProperty('result', this.result)
        this.dev.publishProperty(
            'verification',
            this.verification?.step === 1
                ? '2 · Confirm on'
                : this.verification
                  ? '3 · Confirm off again'
                  : this.profile
                    ? 'Verified'
                    : '1 · Confirm off',
        )
        if (this.extended && this.dev.model.errorOffset !== undefined)
            this.dev.publishProperty(
                'error_code',
                live?.phase === 'Error' ? this.record?.[this.dev.model.errorOffset] : undefined,
            )
        if (this.extended && this.dev.model.delay) this.dev.publishProperty('delay', this.delay)
        for (const [id, value] of Object.entries(this.selected)) this.dev.publishProperty('target_' + id, value)
        const ready = (id: string, enabled: boolean) =>
            this.dev.publishProperty('ready_' + id, enabled ? 'online' : 'offline')
        for (const op of operations) ready(op, allowed.includes(op))
        ready('verify', this.canVerify(now))
        ready('refresh', true)
        ready('reset', !this.pending)
    }

    // Rediscover the same selects with the options for this course. Do not
    // offer choices like 95 °C on Quick 14 or Extra on Easy Care.
    private updateOptions() {
        if (!this.extended || !this.dev.config) return
        const options = this.dev.model.choices(this.dev.model.course.unmap(this.selected.course) ?? 0) ?? {}
        let changed = false
        for (const [id, field] of Object.entries(this.fields)) {
            if (id === 'course') continue
            const opt = options[id]
            const labels = Object.values(opt?.values ?? {})
            // Keep the model's panel order, independent of wire codes.
            const order = this.dev.model.readings[opt?.reading ?? id]?.options
            const values = ['Automatic', ...(order ? order.filter((label) => labels.includes(label)) : labels)]
            if (field.options.join('|') === values.join('|')) continue
            field.options = values
            Object.assign(this.dev.config.components['target_' + id], { options: values })
            changed = true
        }
        if (changed) this.dev.HA.publishConfig(this.dev.id, this.dev.config)
    }

    private reset() {
        this.invalidSelection = false
        this.selected = Object.fromEntries(Object.keys(this.fields).map((id) => [id, 'Automatic']))
        this.delay = 0
        this.updateOptions()
    }
    private verify(now: number) {
        if (!this.canVerify(now) || !this.record) throw Error('Select a course and request fresh status')
        const step = check(this.dev.model.remote, this.record, this.seq, this.verification, now)
        if (typeof step === 'number') {
            this.verification = undefined
            this.profile = { id: this.profileId, offset: step }
            this.result = 'Remote Start verified'
            this.save()
        } else {
            this.verification = step
            this.result = step.step === 1 ? 'Enable Remote Start at the panel' : 'Disable Remote Start at the panel'
        }
    }
    private send(op: Operation, now: number) {
        if (!this.available(now).includes(op)) throw Error('Operation unavailable. Check the panel and staged settings')
        const course = this.dev.model.course
        const code = op === 'apply_settings' ? course.unmap(this.selected.course) : (this.state?.code ?? 0)
        if (code === undefined) throw Error('Choose a course first')
        const body =
            op === 'apply_settings'
                ? apply(this.dev.model, code, this.selected, this.extended)
                : operation(this.dev.model, op, code, op === 'start' ? this.delay : 0)
        this.pending = { op, code, until: now + 15000, requested: op === 'apply_settings' ? this.selected : undefined }
        this.nextWrite = now + 3000
        this.result = 'Waiting for appliance confirmation'
        this.reset()
        this.dev.send(body)
    }

    // Opt-in comparison of panel changes. Only send candidate numeric fields
    // from a fresh idle record, never a raw frame, deploy message or device ID.
    // No HA discovery, retention, disk writes or polling for this topic.
    private sample(now: number) {
        if (!this.sampleUntil || now >= this.sampleUntil || !this.record || now - this.updated > MAX_AGE) return
        if (this.state?.phase !== 'Standby') {
            this.sampleUntil = 0
            return
        }
        const indexes = this.dev.model.panelFields
        const values = JSON.stringify(Object.fromEntries(indexes.map((i) => [i, this.record![i]])))
        if (values === this.lastSample) return
        this.lastSample = values
        this.dev.HA.publishProperty(this.dev.id, 'panel_check', values, { retain: false, qos: 0 })
    }

    setProperty(prop: string, value: string) {
        if (!this.dev.HA.isConnected) return
        const now = Date.now()
        this.render(now)
        try {
            if (prop === 'panel_check' && process.env.RETHINK_X7_PANEL_CHECK === '1') {
                this.sampleUntil = value === 'ON' && this.state?.phase === 'Standby' ? now + 300000 : 0
                this.lastSample = undefined
                this.sample(now)
                return
            }
            if (prop === 'refresh' && value === 'PRESS') return this.query()
            if (this.pending) return
            if (prop.startsWith('target_') && !this.verification) {
                const id = prop.slice(7)
                if (!Object.prototype.hasOwnProperty.call(this.fields, id)) return
                if (!this.fields[id].options.includes(value)) {
                    this.reset()
                    this.invalidSelection = true
                    throw Error('Option unavailable for this course. Selections reset')
                }
                if (id === 'course') {
                    this.invalidSelection = false
                    this.selected = Object.fromEntries(Object.keys(this.fields).map((id) => [id, 'Automatic']))
                    this.delay = 0
                }
                this.selected[id] = value
                if (id === 'course') this.updateOptions()
                this.result = 'Settings staged. Nothing sent'
            } else if (prop === 'delay' && this.extended && this.dev.model.delay) {
                if (value !== '0' && (!/^[1-9][0-9]*$/.test(value) || !this.dev.model.delay.valid(Number(value)))) {
                    this.dev.publishCache.delete('delay')
                    this.invalidSelection = true
                    throw Error(
                        'Reset selections. Delay end must be 0 or ' +
                            this.dev.model.delay.min +
                            '–' +
                            this.dev.model.delay.max +
                            ' hours',
                    )
                }
                this.delay = Number(value)
            } else if (value === 'PRESS') {
                if (prop === 'reset') {
                    this.verification = undefined
                    this.reset()
                    this.result = 'Selections reset'
                } else if (prop === 'verify') this.verify(now)
                else if (operations.includes(prop as Operation)) this.send(prop as Operation, now)
            }
        } catch (error) {
            this.result = error instanceof Error ? error.message : 'Check the appliance'
        }
        this.render(now)
    }
}
