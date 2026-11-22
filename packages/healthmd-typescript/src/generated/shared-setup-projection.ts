// Generated from the Shared Setup v2 contract schema. Do not edit.
export const sharedSetupProjection = {
  "schema": [
    "enum",
    [
      "healthmd.shared_setup"
    ]
  ],
  "schema_version": [
    "enum",
    [
      2
    ]
  ],
  "created_by": {
    "platform": [
      "enum",
      [
        "apple",
        "android"
      ]
    ],
    "app_version": "string"
  },
  "metric_registry": {
    "schema": [
      "enum",
      [
        "healthmd.metric_registry"
      ]
    ],
    "registry_version": [
      "enum",
      [
        1
      ]
    ],
    "registry_sha256": "string"
  },
  "profiles": [
    "array",
    {
      "bundle_id": "string",
      "name": "string",
      "export": {
        "formats": [
          "array",
          [
            "enum",
            [
              "markdown",
              "obsidian_bases",
              "json",
              "csv"
            ]
          ]
        ],
        "include_metadata": "boolean",
        "group_by_category": "boolean",
        "filename_template": "string",
        "folder_template": "string",
        "write_mode": [
          "enum",
          [
            "overwrite",
            "append",
            "update"
          ]
        ],
        "compatibility_detail": [
          "enum",
          [
            "summary",
            "selected_time_series"
          ]
        ]
      },
      "metrics": {
        "enabled_ids": [
          "array",
          "string"
        ]
      },
      "presentation": {
        "date_format": [
          "enum",
          [
            "iso8601",
            "us_short",
            "us_long",
            "eu_short",
            "eu_dot",
            "eu_long",
            "compact",
            "friendly"
          ]
        ],
        "time_format": [
          "enum",
          [
            "hour_24",
            "hour_24_seconds",
            "hour_12",
            "hour_12_seconds"
          ]
        ],
        "units": [
          "enum",
          [
            "metric",
            "imperial"
          ]
        ],
        "frontmatter": {
          "fields": [
            "array",
            {
              "source_key": "string",
              "output_key": "string",
              "enabled": "boolean"
            }
          ],
          "custom_values": [
            "record",
            "string"
          ],
          "placeholders": [
            "array",
            "string"
          ],
          "include_date": "boolean",
          "include_type": "boolean",
          "date_key": "string",
          "type_key": "string",
          "type_value": "string",
          "key_style": [
            "enum",
            [
              "snake_case",
              "camel_case"
            ]
          ]
        },
        "markdown": {
          "style": [
            "enum",
            [
              "standard",
              "compact",
              "detailed",
              "custom"
            ]
          ],
          "custom_text": "string",
          "header_level": "integer",
          "use_emoji": "boolean",
          "include_summary": "boolean",
          "bullet_style": [
            "enum",
            [
              "dash",
              "asterisk",
              "plus"
            ]
          ],
          "origin_dialect": [
            "enum",
            [
              "portable",
              "apple",
              "android"
            ]
          ]
        }
      },
      "individual_entries": {
        "enabled": "boolean",
        "metrics": [
          "record",
          {
            "enabled": "boolean",
            "custom_folder": [
              "nullable",
              "string"
            ]
          }
        ],
        "entries_folder": "string",
        "organize_by_category": "boolean",
        "filename_template": "string"
      },
      "daily_notes": {
        "enabled": "boolean",
        "folder": "string",
        "filename_template": "string",
        "create_if_missing": "boolean",
        "inject_sections": "boolean"
      },
      "destination": {
        "kind": [
          "enum",
          [
            "device_folder",
            "connected_mac",
            "api_endpoint",
            "cloud"
          ]
        ],
        "api_endpoint": [
          "nullable",
          {
            "scheme": [
              "enum",
              [
                "https"
              ]
            ],
            "host": "string",
            "port": [
              "nullable",
              "integer"
            ],
            "path": "string",
            "query_omitted": "boolean",
            "credentials_required": [
              "enum",
              [
                true
              ]
            ]
          }
        ]
      },
      "schedule": [
        "nullable",
        {
          "activation_requested": "boolean",
          "cadence": {
            "value": "integer",
            "unit": [
              "enum",
              [
                "days",
                "weeks",
                "months"
              ]
            ],
            "anchor_date": "string"
          },
          "local_time": {
            "hour": "integer",
            "minute": "integer"
          },
          "weekday": "integer",
          "lookback_days": "integer",
          "date_window": [
            "enum",
            [
              "past_complete_days"
            ]
          ]
        }
      ],
      "platform_extensions": {
        "apple": [
          "nullable",
          {
            "extension_version": [
              "enum",
              [
                2
              ]
            ],
            "export": {
              "organize_formats_into_folders": "boolean",
              "archive_files": "boolean",
              "include_data_dictionary": "boolean",
              "summary_only": "boolean",
              "healthkit_source_archive": [
                "enum",
                [
                  "none",
                  "canonical_v1"
                ]
              ],
              "generate_range_summary": "boolean"
            },
            "daily_notes": {
              "only": "boolean"
            },
            "schedule": [
              "nullable",
              {
                "frequency": [
                  "enum",
                  [
                    "daily",
                    "weekly",
                    "custom"
                  ]
                ],
                "custom_unit": [
                  "enum",
                  [
                    "days",
                    "weeks",
                    "months"
                  ]
                ],
                "today_refresh_requested": "boolean",
                "today_refresh_interval_hours": [
                  "enum",
                  [
                    3,
                    6,
                    12
                  ]
                ]
              }
            ]
          }
        ],
        "android": [
          "nullable",
          {
            "extension_version": [
              "enum",
              [
                2
              ]
            ],
            "export": {
              "mode": [
                "enum",
                [
                  "compatibility",
                  "raw_snapshot"
                ]
              ],
              "legacy_primary_format": [
                "enum",
                [
                  "markdown",
                  "obsidian_bases",
                  "json",
                  "csv"
                ]
              ],
              "compatibility_profile": [
                "enum",
                [
                  "frozen_v4",
                  "analytical_v5"
                ]
              ],
              "include_legacy_aliases": "boolean",
              "include_android_native_fields": "boolean",
              "legacy_data_types": {
                "sleep": "boolean",
                "activity": "boolean",
                "heart": "boolean",
                "vitals": "boolean",
                "body": "boolean",
                "nutrition": "boolean",
                "mobility": "boolean",
                "reproductive_health": "boolean",
                "mindfulness": "boolean",
                "workouts": "boolean",
                "planned_workouts": "boolean",
                "medical_resources": "boolean"
              },
              "subfolder": "string",
              "folder_organization": [
                "enum",
                [
                  "flat",
                  "by_year",
                  "by_month",
                  "by_year_month"
                ]
              ],
              "raw_snapshot": {
                "format": [
                  "enum",
                  [
                    "json",
                    "ndjson"
                  ]
                ],
                "scope": [
                  "enum",
                  [
                    "selected_record_types",
                    "all_authorized_supported_data"
                  ]
                ],
                "include_exercise_routes": "boolean",
                "page_size": "integer"
              }
            }
          }
        ]
      }
    }
  ],
  "active_profile": "string",
  "metric_aliases": [
    "array",
    {
      "semantic_id": "string",
      "equivalence": [
        "enum",
        [
          "platform_exact_or_unavailable",
          "mapped_alias",
          "platform_distinct"
        ]
      ],
      "apple_selection_id": [
        "nullable",
        "string"
      ],
      "android_selection_id": [
        "nullable",
        "string"
      ]
    }
  ]
} as const;
