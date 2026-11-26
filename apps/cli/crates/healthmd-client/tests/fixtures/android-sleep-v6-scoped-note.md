---
sleep_total_hours: 26.000138888888888
sleep_bedtime: 10:00
sleep_wake: 13:00
sleep_light_hours: 26.000138888888888
steps: 42
healthmd_injection_kind: daily_capture_v1
healthmd_daily_injection_v1: "{\"kind\":\"healthmd_daily_capture\",\"record_json\":\"{\\n    \\\"date\\\": \\\"2026-03-08\\\",\\n    \\\"type\\\": \\\"health-data\\\",\\n    \\\"sleep\\\": {\\n        \\\"totalDuration\\\": 93600.5,\\n        \\\"totalDurationFormatted\\\": \\\"26h\\\",\\n        \\\"bedtime\\\": \\\"10:00\\\",\\n        \\\"bedtimeISO\\\": \\\"2026-03-07T15:00:00Z\\\",\\n        \\\"wakeTime\\\": \\\"13:00\\\",\\n        \\\"wakeTimeISO\\\": \\\"2026-03-08T17:00:00.500Z\\\",\\n        \\\"lightSleep\\\": 93600.5,\\n        \\\"lightSleepFormatted\\\": \\\"26h\\\",\\n        \\\"sleepStages\\\": [\\n            {\\n                \\\"stage\\\": \\\"light\\\",\\n                \\\"startDate\\\": \\\"2026-03-07T15:00:00Z\\\",\\n                \\\"endDate\\\": \\\"2026-03-08T17:00:00.500Z\\\",\\n                \\\"durationSeconds\\\": 93600.5,\\n                \\\"exactStartTime\\\": {\\n                    \\\"iso8601\\\": \\\"2026-03-07T10:00-05:00\\\",\\n                    \\\"epochSecond\\\": 1772895600,\\n                    \\\"nano\\\": 0,\\n                    \\\"offset\\\": \\\"-05:00\\\"\\n                },\\n                \\\"exactEndTime\\\": {\\n                    \\\"iso8601\\\": \\\"2026-03-08T13:00:00.500-04:00\\\",\\n                    \\\"epochSecond\\\": 1772989200,\\n                    \\\"nano\\\": 500000000,\\n                    \\\"offset\\\": \\\"-04:00\\\"\\n                }\\n            }\\n        ],\\n        \\\"sleepSessions\\\": [\\n            {\\n                \\\"startTimeISO\\\": \\\"2026-03-07T15:00:00Z\\\",\\n                \\\"endTimeISO\\\": \\\"2026-03-08T17:00:00.500Z\\\",\\n                \\\"notes\\\": \\\"Synthetic complete session\\\",\\n                \\\"exactStartTime\\\": {\\n                    \\\"iso8601\\\": \\\"2026-03-07T10:00-05:00\\\",\\n                    \\\"epochSecond\\\": 1772895600,\\n                    \\\"nano\\\": 0,\\n                    \\\"offset\\\": \\\"-05:00\\\"\\n                },\\n                \\\"exactEndTime\\\": {\\n                    \\\"iso8601\\\": \\\"2026-03-08T13:00:00.500-04:00\\\",\\n                    \\\"epochSecond\\\": 1772989200,\\n                    \\\"nano\\\": 500000000,\\n                    \\\"offset\\\": \\\"-04:00\\\"\\n                }\\n            }\\n        ]\\n    },\\n    \\\"activity\\\": {\\n        \\\"steps\\\": 42\\n    },\\n    \\\"schema\\\": \\\"healthmd.health_data\\\",\\n    \\\"schema_version\\\": 6,\\n    \\\"schema_profile\\\": \\\"android-sleep-v6\\\",\\n    \\\"time_context\\\": {\\n        \\\"calendar_timezone\\\": \\\"America/New_York\\\",\\n        \\\"timestamp_timezone\\\": \\\"UTC\\\",\\n        \\\"sleep_day_attribution\\\": \\\"morning_ends\\\",\\n        \\\"sleep_owner_day_rule\\\": \\\"session_end_date\\\",\\n        \\\"sleep_interval_clipping\\\": \\\"none\\\"\\n    },\\n    \\\"unit_system\\\": \\\"metric\\\",\\n    \\\"units\\\": {\\n        \\\"sleep_light_hours\\\": \\\"hours\\\",\\n        \\\"sleep_total_hours\\\": \\\"hours\\\",\\n        \\\"steps\\\": \\\"steps\\\"\\n    }\\n}\",\"version\":1}"
healthmd_daily_injection_v2: null
---

# Health Data — 2026-03-08

5 metrics recorded.

## Sleep
- **Total Sleep:** 26.00 hours
- **Bedtime:** 10:00 time
- **Wake Time:** 13:00 time
- **Light Sleep:** 26.00 hours

## Activity
- **Steps:** 42 count

## Sleep Stage Details
| Start (UTC) | End (UTC) | Stage | Native Record (JSON) |
|---|---|---|---|
| 2026-03-07T15:00:00Z | 2026-03-08T17:00:00.500Z | light | `{"stage":"light","startDate":"2026-03-07T15:00:00Z","endDate":"2026-03-08T17:00:00.500Z","durationSeconds":93600.5,"exactStartTime":{"iso8601":"2026-03-07T10:00-05:00","epochSecond":1772895600,"nano":0,"offset":"-05:00"},"exactEndTime":{"iso8601":"2026-03-08T13:00:00.500-04:00","epochSecond":1772989200,"nano":500000000,"offset":"-04:00"}}` |

## Sleep Session Details
| Start (UTC) | End (UTC) | Native Record (JSON) |
|---|---|---|
| 2026-03-07T15:00:00Z | 2026-03-08T17:00:00.500Z | `{"startTimeISO":"2026-03-07T15:00:00Z","endTimeISO":"2026-03-08T17:00:00.500Z","notes":"Synthetic complete session","exactStartTime":{"iso8601":"2026-03-07T10:00-05:00","epochSecond":1772895600,"nano":0,"offset":"-05:00"},"exactEndTime":{"iso8601":"2026-03-08T13:00:00.500-04:00","epochSecond":1772989200,"nano":500000000,"offset":"-04:00"}}` |
