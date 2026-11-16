# React Native invokes the fixed callable-module interface and result module by name.
-keep interface com.healthmd.typescripthost.HealthMdRegistryHost$RegistryCallable { *; }
-keep class com.healthmd.typescripthost.HealthMdRegistryHost$ResultModule { *; }

# Separate private daily-shadow callable and narrow native capability module.
-keep interface com.healthmd.typescripthost.HealthMdDailyShadowHost$DailyShadowCallable { *; }
-keep class com.healthmd.typescripthost.HealthMdDailyShadowHost$DailyModule { *; }
