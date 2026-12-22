# ioBroker.juwel-helialux

![Logo](admin/juwel-helialux.png)

Adapter to integrate **MyJUWEL Cloud** devices from [JUWEL Aquarium](https://juwel-aquarium.de) into ioBroker.

## Supported Devices
- **[JUWEL HeliaLux SmartControl](https://juwel-aquarium.de)** (Brightness, RGBW channels, active preset, mode, WiFi RSSI)
- **[JUWEL Eccoflow Smart](https://juwel-aquarium.de)** (Pump speed %, flow rate l/h, RPM, clean counter, mode)
- **[JUWEL SmartFeed](https://juwel-aquarium.de)** (Feed chamber status, feed quantity, LED switch, status)

## Prerequisites & Usage

### Prerequisites
- An active **MyJUWEL** account (registered via the MyJUWEL app).
- At least one compatible JUWEL Smart device linked to your MyJUWEL Cloud account.

### Configuration
Open the adapter instance settings in ioBroker and configure the following parameters:
- **Email & Password:** Your login credentials for the MyJUWEL Cloud.
- **Poll Interval (seconds):** Defines how often the adapter fetches updated device data from the cloud (minimum 10 seconds, maximum 300 seconds).
- **Maintenance Intervals:** Optional intervals (in days) to track maintenance cycles such as pump cleaning or impeller replacement.

### Functionality & Limitations
- **Read-only:** This adapter currently only reads status and sensor values from the MyJUWEL Cloud. Controlling devices or changing settings from ioBroker is not supported.
- **Created States:** For each discovered device, the adapter creates a device folder containing connection status (`unreachable`, `connected`), device metadata, current sensor/operating values, and calculated maintenance countdowns.

## Screenshots

### Objects in ioBroker
![ioBroker objects](docs/img/1.png)

![ioBroker objects](docs/img/2.png)

![ioBroker objects](docs/img/3.png)

![ioBroker objects](docs/img/4.png)

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->

### **WORK IN PROGRESS**
- (ug0box) translated README and admin UI into English and added i18n translations
- (ug0box) added `unreachable` state with role `indicator.maintenance.unreach`
- (ug0box) added request timeouts, sequential polling, and sanitized device IDs

### 0.1.13 (2026-12-22) 

### 0.1.13 (2026-12-22) 
- (ug0box) fixed API_BASE URL

### 0.1.12 (2026-12-22) 
- (ug0box) fixed state roles for read-only objects.

### 0.1.11 (2026-12-21)
- (ug0box) fixed mocha path in package.json test scripts

### 0.1.10 (2026-12-21)
- (ug0box) updated @iobroker/testing dependency and adapter icon

### 0.1.9 (2026-12-21)
- (ug0box) updated adapter metadata for repository check

### 0.1.8 (2026-12-21)
- (ug0box) added screenshots to README

### 0.1.7 (2026-12-21)
- (ug0box) added several bug fixes and data points

### 0.1.5 (2026-12-05)
* (ug0box) added integration tests and fixed syntax error

### 0.1.4 (2026-12-05)
* (ug0box) added integration tests and fixed syntax error

### 0.1.3 (2026-12-05)
* (ug0box) added integration tests and fixed syntax error

### 0.1.2 (2026-12-05)
* (ug0box) fixed timer handling and updated adapter metadata for repository check

### 0.1.1 (2026-12-05)
* (ug0box) updated README installation instructions

### 0.1.0 (2026-12-05)
* (ug0box) initial release

## License
Licensed under the [Apache License, Version 2.0](LICENSE).

Copyright (c) 2026 Alf <Virus2k12@gmail.com>

