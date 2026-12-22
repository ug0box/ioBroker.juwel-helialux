"use strict";

const { Adapter } = require("@iobroker/adapter-core");

const API_BASE = "https://app-api.prod.qconnex.io";
const REQUEST_TIMEOUT_MS = 10000;

class JuwelHeliaLux extends Adapter {
    constructor(options = {}) {
        super({
            ...options,
            name: "juwel-helialux"
        });

        this.accessToken = null;
        this.pollTimer = null;
        this.pollInterval = 30000;
        this.devices = {};
        this.createdObjects = new Set();
        this.isUnloading = false;

        this.on("ready", this.onReady.bind(this));
        this.on("unload", this.onUnload.bind(this));
    }

    async onReady() {
        if (!this.config || !this.config.email || !this.config.password) {
            this.log.warn("Please configure MyJUWEL email and password in adapter settings.");
            await this.setStateAsync("info.connection", false, true);
            return;
        }

        const rawInterval = Number(this.config.pollInterval) || 30;
        this.pollInterval = Math.min(Math.max(rawInterval, 10), 300) * 1000;

        try {
            await this.login();
            await this.discoverDevices();
        } catch (err) {
            this.log.error(`Initialization failed: ${err.message}. Will retry automatically.`);
            await this.setStateAsync("info.connection", false, true);
        }

        this.startPolling();
    }

    async onUnload(callback) {
        this.isUnloading = true;
        try {
            if (this.pollTimer) {
                this.clearTimeout(this.pollTimer);
                this.pollTimer = null;
            }
            await this.setStateAsync("info.connection", false, true);
            callback();
        } catch (e) {
            callback();
        }
    }

    sanitizeId(rawId) {
        return String(rawId)
            .replace(this.FORBIDDEN_CHARS, "_")
            .replace(/\s+/g, "_");
    }

    async login() {
        const response = await fetch(`${API_BASE}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                email: this.config.email,
                password: this.config.password,
                environmentName: "Juwel"
            }),
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        if (!response.ok) {
            throw new Error(`Login failed (${response.status})`);
        }
        const data = await response.json();
        this.accessToken = data.accessToken || data.accountToken;
        if (!this.accessToken) {
            throw new Error("No accessToken received from MyJUWEL cloud");
        }
        this.log.info("Successfully logged into MyJUWEL cloud");
        await this.setStateAsync("info.connection", true, true);
    }

    async discoverDevices() {
        if (!this.accessToken) {
            await this.login();
        }
        const response = await fetch(`${API_BASE}/device`, {
            method: "GET",
            headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        if (!response.ok) {
            throw new Error(`Device discovery failed (${response.status})`);
        }
        const data = await response.json();
        const list = Array.isArray(data) ? data : (Array.isArray(data.devices) ? data.devices : []);

        this.devices = {};
        for (const item of list) {
            const rawId = item.cloudDeviceId || item.id;
            if (!rawId) continue;
            const id = this.sanitizeId(rawId);
            const name = item.name || item.deviceName || id;
            this.devices[id] = { id, cloudDeviceId: String(rawId), name };

            await this.setObjectNotExistsAsync(id, {
                type: "device",
                common: { name },
                native: { cloudDeviceId: String(rawId) }
            });
        }
        this.log.info(`Discovered ${Object.keys(this.devices).length} MyJUWEL device(s)`);
    }
    startPolling() {
        if (this.pollTimer) {
            this.clearTimeout(this.pollTimer);
            this.pollTimer = null;
        }

        const runCycle = async () => {
            if (this.isUnloading) return;
            try {
                await this.pollAllDevices();
            } finally {
                if (!this.isUnloading) {
                    this.pollTimer = this.setTimeout(runCycle, this.pollInterval);
                }
            }
        };

        runCycle();
    }

    async pollAllDevices() {
        try {
            if (!this.accessToken) {
                await this.login();
            }
            if (Object.keys(this.devices).length === 0) {
                await this.discoverDevices();
            }
        } catch (err) {
            this.log.warn(`Cloud connection failed: ${err.message}`);
            await this.setStateAsync("info.connection", false, true);
            return;
        }

        let anySuccess = false;
        for (const device of Object.values(this.devices)) {
            try {
                const state = await this.fetchDeviceState(device.cloudDeviceId);
                await this.updateDeviceStates(device, state);
                anySuccess = true;
            } catch (err) {
                this.log.warn(`Failed to poll ${device.name}: ${err.message}`);
            }
        }

        if (Object.keys(this.devices).length > 0) {
            await this.setStateAsync("info.connection", anySuccess, true);
        }
    }

    async fetchDeviceState(cloudDeviceId) {
        if (!this.accessToken) await this.login();
        let response = await fetch(`${API_BASE}/device/${cloudDeviceId}/state`, {
            method: "GET",
            headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
        });
        if (response.status === 401) {
            await this.login();
            response = await fetch(`${API_BASE}/device/${cloudDeviceId}/state`, {
                method: "GET",
                headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" },
                signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
            });
        }
        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }
        return await response.json();
    }

    async upsertState(id, name, type, role, unit, value) {
        if (value === undefined || value === null) return;
        if (!this.createdObjects.has(id)) {
            await this.extendObjectAsync(id, {
                type: "state",
                common: { name, type, role, unit: unit || "", read: true, write: false },
                native: {}
            });
            this.createdObjects.add(id);
        }
        await this.setStateChangedAsync(id, value, true);
    }

    async upsertServiceInterval(device, s, rawKey, label, intervalDays) {
        if (typeof s[rawKey] !== "number" || !intervalDays) return;
        const base = device.id;
        const elapsed = Math.max(0, s[rawKey]);
        const remaining = Math.max(0, intervalDays - elapsed);
        const percent = Math.floor((remaining / intervalDays) * 100);
        await this.upsertState(`${base}.${rawKey}`, `${label} – Days since maintenance`, "number", "value", "d", elapsed);
        await this.upsertState(`${base}.${rawKey}_remaining_days`, `${label} – Days remaining`, "number", "value", "d", remaining);
        await this.upsertState(`${base}.${rawKey}_percent`, `${label} – Interval remaining`, "number", "value", "%", percent);
    }

    async updateDeviceStates(device, s) {
        const base = device.id;
        const isConnected = Boolean(s.connected);
        await this.upsertState(`${base}.connected`, "Connected", "boolean", "indicator", "", isConnected);
        await this.upsertState(`${base}.unreachable`, "Unreachable", "boolean", "indicator.maintenance.unreach", "", !isConnected);
        if (s.lastActivityTime) await this.upsertState(`${base}.lastActivityTime`, "Last Activity", "string", "date", "", String(s.lastActivityTime));
        if (s.wifi_parameters && typeof s.wifi_parameters.rssi === "number") {
            await this.upsertState(`${base}.rssi`, "WiFi Signal", "number", "value.rssi", "dBm", s.wifi_parameters.rssi);
        }
        if (s.mode !== undefined) await this.upsertState(`${base}.mode`, "Mode", "string", "text", "", String(s.mode));
        if (s.status !== undefined) await this.upsertState(`${base}.status`, "Status", "string", "text", "", String(s.status));
        if (s.power !== undefined) await this.upsertState(`${base}.power`, "Power", "string", "text", "", String(s.power));
        if (typeof s.power_on === "number") await this.upsertState(`${base}.power_on`, "Power On", "boolean", "sensor.switch", "", s.power_on !== 0);
        if (typeof s.active_command === "number") await this.upsertState(`${base}.active_command`, "Active Command", "number", "value", "", s.active_command);
        if (typeof s.active_scene === "string") await this.upsertState(`${base}.active_scene`, "Active Scene", "string", "text", "", s.active_scene);
        if (typeof s.fwversion === "string") await this.upsertState(`${base}.fwversion`, "Firmware Version", "string", "info.firmware", "", s.fwversion);
        if (typeof s.open_slots === "number") await this.upsertState(`${base}.open_slots`, "Open Slots", "number", "value", "", s.open_slots);
        if (Array.isArray(s.error)) await this.upsertState(`${base}.error`, "Errors", "string", "json", "", JSON.stringify(s.error));
        if (Array.isArray(s.error_log)) await this.upsertState(`${base}.error_log`, "Error Log", "string", "json", "", JSON.stringify(s.error_log));

        if (s.brightness && typeof s.brightness.percentage === "number") {
            await this.upsertState(`${base}.brightness`, "Brightness", "number", "value.dimmer", "%", s.brightness.percentage);
        }
        if (s.white && typeof s.white.value === "number") {
            await this.upsertState(`${base}.white`, "White Channel", "number", "value", "", s.white.value);
        }
        if (s.color && typeof s.color === "object") {
            if (typeof s.color.red === "number") await this.upsertState(`${base}.red`, "Red Channel", "number", "value", "", s.color.red);
            if (typeof s.color.green === "number") await this.upsertState(`${base}.green`, "Green Channel", "number", "value", "", s.color.green);
            if (typeof s.color.blue === "number") await this.upsertState(`${base}.blue`, "Blue Channel", "number", "value", "", s.color.blue);
        }
        if (typeof s.active_preset === "number") {
            await this.upsertState(`${base}.activePreset`, "Active Preset", "number", "value", "", s.active_preset);
        }
        if (s.fade && typeof s.fade === "object") {
            if (typeof s.fade.in === "number") await this.upsertState(`${base}.fade_in`, "Fade In", "number", "value", "", s.fade.in);
            if (typeof s.fade.out === "number") await this.upsertState(`${base}.fade_out`, "Fade Out", "number", "value", "", s.fade.out);
        }
        if (typeof s.preset_count === "number") await this.upsertState(`${base}.preset_count`, "Preset Count", "number", "value", "", s.preset_count);
        if (Array.isArray(s.preset_id_by_weekday)) await this.upsertState(`${base}.preset_id_by_weekday`, "Preset ID by Weekday", "string", "json", "", JSON.stringify(s.preset_id_by_weekday));
        if (Array.isArray(s.presets)) await this.upsertState(`${base}.presets`, "Presets", "string", "json", "", JSON.stringify(s.presets));
        if (typeof s.preview === "boolean") await this.upsertState(`${base}.preview`, "Preview", "boolean", "indicator", "", s.preview);
        if (typeof s.service === "boolean") await this.upsertState(`${base}.service`, "Service Mode", "boolean", "indicator", "", s.service);

        if (typeof s.speed === "number") await this.upsertState(`${base}.speed`, "Pump Speed", "number", "value", "%", s.speed);
        if (typeof s.speed_lph === "number") await this.upsertState(`${base}.speed_lph`, "Flow Rate", "number", "value", "l/h", s.speed_lph);
        if (typeof s.speed_rpm === "number") await this.upsertState(`${base}.speed_rpm`, "Pump RPM", "number", "value", "rpm", s.speed_rpm);

        if (typeof s.h2o_temp === "number") {
            const tempId = `${base}.h2o_temp`;
            if (!this.createdObjects.has(tempId)) {
                await this.extendObjectAsync(tempId, {
                    type: "state",
                    common: { name: "Water Temperature", type: "number", role: "value.temperature", unit: "°C", read: true, write: false },
                    native: {}
                });
                this.createdObjects.add(tempId);
            }
            if (s.h2o_temp === 255) {
                await this.setStateAsync(tempId, null, true);
            } else {
                await this.setStateChangedAsync(tempId, s.h2o_temp / 10, true);
            }
        }
        await this.upsertServiceInterval(device, s, "clean_pump", "Clean Pump", Number(this.config.cleanPumpIntervalDays) || 30);
        await this.upsertServiceInterval(device, s, "impeller", "Impeller", Number(this.config.impellerIntervalDays) || 365);

        if (typeof s.effect === "number") await this.upsertState(`${base}.effect`, "Effect", "number", "value", "", s.effect);
        if (typeof s.effect_intensity === "number") await this.upsertState(`${base}.effect_intensity`, "Effect Intensity", "number", "value", "%", s.effect_intensity);
        if (typeof s.service_mode === "boolean") await this.upsertState(`${base}.service_mode`, "Service Mode", "boolean", "indicator", "", s.service_mode);
        if (s.power_profile && typeof s.power_profile === "object") {
            const pp = s.power_profile;
            if (typeof pp.id === "number") await this.upsertState(`${base}.power_profile_id`, "Power Profile ID", "number", "value", "", pp.id);
            if (typeof pp.limit === "number") await this.upsertState(`${base}.power_profile_limit`, "Power Profile Limit", "number", "value", "%", pp.limit);
            if (typeof pp.default === "number") await this.upsertState(`${base}.power_profile_default`, "Power Profile Default", "number", "value", "%", pp.default);
            if (typeof pp.effect === "number") await this.upsertState(`${base}.power_profile_effect`, "Power Profile Effect", "number", "value", "", pp.effect);
            if (typeof pp.effect_intensity === "number") await this.upsertState(`${base}.power_profile_effect_intensity`, "Power Profile Effect Intensity", "number", "value", "%", pp.effect_intensity);
        }
        if (s.settings && typeof s.settings === "object") {
            const st = s.settings;
            if (typeof st.power_limit === "boolean") await this.upsertState(`${base}.power_limit`, "Power Limit Enabled", "boolean", "indicator", "", st.power_limit);
            if (st.temp_limits && typeof st.temp_limits === "object") {
                if (typeof st.temp_limits.min === "number") await this.upsertState(`${base}.temp_limit_min`, "Min Temperature Limit", "number", "value.temperature", "°C", st.temp_limits.min);
                if (typeof st.temp_limits.max === "number") await this.upsertState(`${base}.temp_limit_max`, "Max Temperature Limit", "number", "value.temperature", "°C", st.temp_limits.max);
            }
            if (st.night_mode && typeof st.night_mode === "object") {
                const nm = st.night_mode;
                if (typeof nm.enabled === "boolean") await this.upsertState(`${base}.night_mode_enabled`, "Night Mode Enabled", "boolean", "indicator", "", nm.enabled);
                if (typeof nm.power === "number") await this.upsertState(`${base}.night_mode_power`, "Night Mode Power", "number", "value", "%", nm.power);
                if (typeof nm.start_hour === "number") await this.upsertState(`${base}.night_mode_start_hour`, "Night Mode Start Hour", "number", "value", "", nm.start_hour);
                if (typeof nm.start_minute === "number") await this.upsertState(`${base}.night_mode_start_minute`, "Night Mode Start Minute", "number", "value", "", nm.start_minute);
                if (typeof nm.end_hour === "number") await this.upsertState(`${base}.night_mode_end_hour`, "Night Mode End Hour", "number", "value", "", nm.end_hour);
                if (typeof nm.end_minute === "number") await this.upsertState(`${base}.night_mode_end_minute`, "Night Mode End Minute", "number", "value", "", nm.end_minute);
                if (typeof nm.effect === "number") await this.upsertState(`${base}.night_mode_effect`, "Night Mode Effect", "number", "value", "", nm.effect);
                if (typeof nm.effect_intensity === "number") await this.upsertState(`${base}.night_mode_effect_intensity`, "Night Mode Effect Intensity", "number", "value", "%", nm.effect_intensity);
            }
        }

        if (typeof s.feed_chamber_status === "number") await this.upsertState(`${base}.feed_chamber_status`, "Feed Chamber Status", "number", "value", "", s.feed_chamber_status);
        if (typeof s.feed_quantity === "number") await this.upsertState(`${base}.feed_quantity`, "Feed Quantity", "number", "value", "", s.feed_quantity);
        if (typeof s.led_switch === "number") await this.upsertState(`${base}.led_switch`, "LED Switch", "number", "value", "", s.led_switch);
        if (typeof s.feed === "number") await this.upsertState(`${base}.feed`, "Feed", "number", "value", "", s.feed);
        if (typeof s.feed_trigger === "number") await this.upsertState(`${base}.feed_trigger`, "Feed Trigger", "number", "value", "", s.feed_trigger);
        if (typeof s.feed_key_quantity === "number") await this.upsertState(`${base}.feed_key_quantity`, "Feed Key Quantity", "number", "value", "", s.feed_key_quantity);
        if (typeof s.feed_motor_status === "number") await this.upsertState(`${base}.feed_motor_status`, "Feed Motor Status", "number", "value", "", s.feed_motor_status);
        for (const [key, label] of [["last_feed_ts", "Last Feed"], ["last_routine_ts", "Last Routine"]]) {
            if (typeof s[key] === "number" && s[key] > 0) await this.upsertState(`${base}.${key}`, label, "string", "date", "", new Date(s[key] * 1000).toISOString());
        }
    }
}

if (require.main === module) {
    new JuwelHeliaLux();
} else {
    module.exports = (options) => new JuwelHeliaLux(options);
}

