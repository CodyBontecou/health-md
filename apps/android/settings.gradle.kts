pluginManagement {
    repositories {
        google {
            content {
                includeGroupByRegex("com\\.android.*")
                includeGroupByRegex("com\\.google.*")
                includeGroupByRegex("androidx.*")
            }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "HealthMd"
include(":app")
include(":direct-protocol")
include(":healthmd-core")
include(":typescript-host")
include(":wearable-contract")
include(":wear")

// Explicit synthetic planner/Hermes conformance APK; no shipping application dependency.
include(":planner-host-conformance")
