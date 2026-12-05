"use strict";

const { Adapter } = require("@iobroker/adapter-core");

const API_BASE = "https://app-api.prod.qconnex.io";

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

        this.on("ready", this.onReady.bind(this));
        this.on("unload", this.onUnload.bind(this));
    }

    async onReady() {
        if (!this.config || !this.config.email || !this.config.password) {
            this.log.warn("Please configure MyJUWEL email and password in adapter settings.");
            await this.setStateAsync("info.connection", false, true);
            return;
        }

        this.pollInterval = Math.max(10, Number(this.config.pollInterval) || 30) * 1000;

        try {
            await this.login();
            await this.discoverDevices();
            this.startPolling();
        } catch (err) {
            this.log.error(`Initialization failed: ${err.message}`);
            await this.setStateAsync("info.connection", false, true);
        }
    }

       async onUnload(callback) {
        try {
            if (this.pollTimer) {
                this.clearInterval(this.pollTimer);
                this.pollTimer = null;
            }
            await this.setStateAsync("info.connection", false, true);
            callback();
        } catch (e) {
            callback();
        }
    }


    async login() {
        const response = await fetch(`${API_BASE}/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json", "Accept": "application/json" },
            body: JSON.stringify({
                email: this.config.email,
                password: this.config.password,
                environmentName: "Juwel"
            })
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
        const response = await fetch(`${API_BASE}/device`, {
            method: "GET",
            headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" }
        });
        if (!response.ok) {
            throw new Error(`Device discovery failed (${response.status})`);
        }
        const data = await response.json();
        const list = Array.isArray(data) ? data : (Array.isArray(data.devices) ? data.devices : []);

        this.devices = {};
        for (const item of list) {
            const id = item.cloudDeviceId || item.id;
            if (!id) continue;
            const name = item.name || item.deviceName || id;
            this.devices[id] = { id, name, type: item.type || "device" };

            await this.setObjectNotExistsAsync(id, {
                type: "device",
                common: { name },
                native: { cloudDeviceId: id }
            });
        }
        this.log.info(`Discovered ${Object.keys(this.devices).length} MyJUWEL device(s)`);
    }

    
    }    startPolling() {
        if (this.pollTimer) {
            this.clearInterval(this.pollTimer);
        }
        this.pollAllDevices();
        this.pollTimer = this.setInterval(() => this.pollAllDevices(), this.pollInterval);
    }


    async pollAllDevices() {
        for (const device of Object.values(this.devices)) {
            try {
                const state = await this.fetchDeviceState(device.id);
                await this.updateDeviceStates(device, state);
            } catch (err) {
                this.log.warn(`Failed to poll ${device.name}: ${err.message}`);
            }
        }
    }

    async fetchDeviceState(cloudDeviceId) {
        if (!this.accessToken) await this.login();
        let response = await fetch(`${API_BASE}/device/${cloudDeviceId}/state`, {
            method: "GET",
            headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" }
        });
        if (response.status === 401) {
            await this.login();
            response = await fetch(`${API_BASE}/device/${cloudDeviceId}/state`, {
                method: "GET",
                headers: { "Authorization": `Bearer ${this.accessToken}`, "Accept": "application/json" }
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
            await this.setObjectNotExistsAsync(id, {
                type: "state",
                common: { name, type, role, unit: unit || "", read: true, write: false },
                native: {}
            });
            this.createdObjects.add(id);
        }
        await this.setStateChangedAsync(id, value, true);
    }

    async updateDeviceStates(device, s) {
        const base = device.id;
        await this.upsertState(`${base}.connected`, "Connected", "boolean", "indicator.connected", "", Boolean(s.connected));
        if (s.lastActivityTime) await this.upsertState(`${base}.lastActivityTime`, "Last Activity", "string", "date", "", String(s.lastActivityTime));
        if (s.wifi_parameters && typeof s.wifi_parameters.rssi === "number") {
            await this.upsertState(`${base}.rssi`, "WiFi Signal", "number", "value.rssi", "dBm", s.wifi_parameters.rssi);
        }
        if (s.mode !== undefined) await this.upsertState(`${base}.mode`, "Mode", "string", "text", "", String(s.mode));
        if (s.status !== undefined) await this.upsertState(`${base}.status`, "Status", "string", "text", "", String(s.status));
        if (s.power !== undefined) await this.upsertState(`${base}.power`, "Power", "string", "text", "", String(s.power));

        // HeliaLux Lichtkanäle & Presets
        if (s.brightness && typeof s.brightness.percentage === "number") {
            await this.upsertState(`${base}.brightness`, "Brightness", "number", "level.dimmer", "%", s.brightness.percentage);
        }
        if (s.white && typeof s.white.value === "number") {
            await this.upsertState(`${base}.white`, "White Channel", "number", "level", "", s.white.value);
        }
        if (s.color && typeof s.color === "object") {
            if (typeof s.color.red === "number") await this.upsertState(`${base}.red`, "Red Channel", "number", "level.color.red", "", s.color.red);
            if (typeof s.color.green === "number") await this.upsertState(`${base}.green`, "Green Channel", "number", "level.color.green", "", s.color.green);
            if (typeof s.color.blue === "number") await this.upsertState(`${base}.blue`, "Blue Channel", "number", "level.color.blue", "", s.color.blue);
        }
        if (typeof s.active_preset === "number") {
            await this.upsertState(`${base}.activePreset`, "Active Preset", "number", "level", "", s.active_preset);
        }

        // Eccoflow Pumpe
        if (typeof s.speed === "number") await this.upsertState(`${base}.speed`, "Pump Speed", "number", "level", "%", s.speed);
        if (typeof s.speed_lph === "number") await this.upsertState(`${base}.speed_lph`, "Flow Rate", "number", "value", "l/h", s.speed_lph);
        if (typeof s.speed_rpm === "number") await this.upsertState(`${base}.speed_rpm`, "Pump RPM", "number", "value", "rpm", s.speed_rpm);
        if (typeof s.clean_pump === "number") await this.upsertState(`${base}.clean_pump`, "Clean Pump Counter", "number", "value", "", s.clean_pump);

        // SmartFeed Futterautomat
        if (typeof s.feed_chamber_status === "number") await this.upsertState(`${base}.feed_chamber_status`, "Feed Chamber Status", "number", "value", "", s.feed_chamber_status);
        if (typeof s.feed_quantity === "number") await this.upsertState(`${base}.feed_quantity`, "Feed Quantity", "number", "level", "", s.feed_quantity);
        if (typeof s.led_switch === "number") await this.upsertState(`${base}.led_switch`, "LED Switch", "number", "switch", "", s.led_switch);
    }
}

if (require.main === module) {
    new JuwelHeliaLux();
} else {
    module.exports = (options) => new JuwelHeliaLux(options);
}
