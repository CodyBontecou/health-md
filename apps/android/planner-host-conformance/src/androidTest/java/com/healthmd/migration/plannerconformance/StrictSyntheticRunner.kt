package com.healthmd.migration.plannerconformance

import android.app.Application
import android.content.Context
import android.content.pm.PackageManager
import android.os.Bundle
import androidx.test.runner.AndroidJUnitRunner

/** Deny unexpected startup before Application construction/provider installation. */
class StrictSyntheticRunner : AndroidJUnitRunner() {
    override fun newApplication(loader: ClassLoader, className: String, context: Context): Application {
        check(className == "android.app.Application")
        val packageName = context.packageName
        check(packageName in setOf(PACKAGE, PROFILE_OVERLAP_PACKAGE, COMPOSER_DRAFT_PACKAGE, ARCHIVE_ENDPOINT_ATTENTION_PACKAGE))
        @Suppress("DEPRECATION")
        val info = context.packageManager.getPackageInfo(packageName,
            PackageManager.GET_PERMISSIONS or PackageManager.GET_PROVIDERS or
                PackageManager.GET_SERVICES or PackageManager.GET_RECEIVERS or PackageManager.GET_ACTIVITIES)
        check(info.applicationInfo?.className == "android.app.Application")
        check(info.providers.isNullOrEmpty() && info.services.isNullOrEmpty() &&
            info.receivers.isNullOrEmpty() && info.activities.isNullOrEmpty())
        check(info.requestedPermissions.orEmpty().all {
            it == "$packageName.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION"
        })
        return super.newApplication(loader, className, context)
    }
    override fun onCreate(arguments: Bundle?) {
        val allowed = setOf(SELECTOR, WEEK_FOLDER_SELECTOR, QUALIFIED_SHADOW_SELECTOR, METADATA_DISABLED_SELECTOR,
            QUALIFIED_FOUR_FORMAT_SELECTOR, QUALIFIED_MARKDOWN_ONLY_SELECTOR, QUALIFIED_CUSTOM_DATE_KEY_SELECTOR,
            FRESH_CAPTURE_SELECTOR, SCHEDULED_FIRST_CAPTURE_SELECTOR, JOURNAL_FILENAME_OWNER_SELECTOR,
            JOURNAL_ALTERNATE_FOUR_FORMATS_SELECTOR,
            SCHEDULED_MIXED_BODY_FORMAT_MASKS_SELECTOR,
            SCHEDULED_MIXED_BODY_SELECTOR,
            SCHEDULED_SINGLETON_FAMILY_SELECTOR,
            SCHEDULED_MIXED_BODY_DRIVE_SELECTOR,
            SCHEDULED_TWO_DAY_RANGE_SELECTOR, TODAY_REFRESH_SLOTS_SELECTOR, SCHEDULED_DRIVE_RENDERER_SELECTOR,
            FOREGROUND_MIXED_BODY_GATEWAY_RENDERER_SELECTOR,
            FOREGROUND_GATEWAY_RENDERER_SELECTOR, FOREGROUND_RICH_SUMMARY_SELECTOR, FOREGROUND_RICH_METADATA_OFF_SELECTOR,
            FOREGROUND_RICH_FORMAT_FAMILY_SELECTOR,
            FOREGROUND_RICH_METADATA_OFF_FORMAT_FAMILY_SELECTOR,
            EXPLICIT_SPARSE_V5_FRAMED_SELECTOR,
            EXPLICIT_SPARSE_V5_JSON_CSV_SELECTOR,
            EXPLICIT_WAKE_DATE_V6_PREVIEW_SELECTOR,
            ANALYTICAL_V7_BODY_PREVIEW_SELECTOR, ANALYTICAL_V7_EXPANSION_PREVIEW_SELECTOR,
            ANALYTICAL_V7_FOUR_FORMAT_PREVIEW_SELECTOR, ANALYTICAL_V7_METADATA_PREVIEW_SELECTOR,
            ANALYTICAL_V7_APPEND_PREVIEW_SELECTOR, ANALYTICAL_V7_UPDATE_PREVIEW_SELECTOR,
            ANALYTICAL_V7_APPEND_WRITER_SELECTOR, ANALYTICAL_V7_UPDATE_WRITER_SELECTOR,
            QUALIFIED_FRESH_BERLIN_DETAIL_SELECTOR,
            GROUPED_DETAIL_OWNER_SELECTOR, FOREGROUND_BOUNDED_GROUPED_GRANULAR_SELECTOR, RICH_ALIASES_OWNER_SELECTOR,
            FOREGROUND_BOUNDED_GROUPED_GRANULAR_JSON_SELECTOR,
            FOREGROUND_BOUNDED_GROUPED_GRANULAR_MASK_SELECTOR,
            FOREGROUND_GROUPED_GRANULAR_METADATA_OFF_SELECTOR,
            FORMAT_SUBSETS_OWNER_SELECTOR, FOREGROUND_APPEND_OWNER_SELECTOR, STEP_FORMAT_FAMILY_OWNER_SELECTOR,
            STEP_FORMAT_FAMILY_METADATA_OFF_SELECTOR,
            STEP_FORMAT_FAMILY_ISO_WEEK_SELECTOR,
            STEP_FORMAT_FAMILY_ISO_WEEK_ROLLOVER_SELECTOR,
            STEP_FORMAT_FAMILY_YEAR_MONTH_SELECTOR,
            STEP_FORMAT_FAMILY_YEAR_MONTH_ALL_FORMATS_SELECTOR,
            STEP_FORMAT_FAMILY_YEAR_AND_MONTH_SELECTOR,
            ISOLATED_FOLDER_PREVIEW_CANDIDATE_SELECTOR,
            METADATA_PAIR_OWNER_SELECTOR, JOURNAL_PAIR_OWNER_SELECTOR, UPDATE_PAYLOAD_OWNER_SELECTOR,
            QUALIFIED_MANUAL_BERLIN_DETAIL_API_SELECTOR,
            QUALIFIED_MANUAL_BERLIN_API_SELECTOR,
            QUALIFIED_API_SELECTOR, QUALIFIED_MIXED_API_SELECTOR,
            QUALIFIED_NO_DATA_RANGE_API_SELECTOR, QUALIFIED_NO_DATA_RANGE_CANCEL_SELECTOR, QUALIFIED_TWO_SUCCESS_API_SELECTOR,
            QUALIFIED_THREE_DAY_INTERIOR_API_SELECTOR,
            QUALIFIED_EIGHT_DAY_DEFAULT_API_SELECTOR,
            QUALIFIED_MANUAL_API_CONTIGUOUS_SUCCESS_SELECTOR,
            QUALIFIED_SCHEDULED_CREATED_API_SELECTOR, QUALIFIED_SCHEDULED_MIXED_BODY_API_SELECTOR,
            LOS_ANGELES_OWNER_SELECTOR, FRESH_LOS_ANGELES_PAIR_SELECTOR, STEP_RANGE_MASKS_SELECTOR, THREE_DAY_STEPS_SELECTOR,
            PERSISTED_WORKOUT_OWNER_SELECTOR, MIXED_BODY_OWNER_SELECTOR, DIRECT_APPEND_OWNER_SELECTOR, DIRECT_UPDATE_OWNER_SELECTOR,
            DIRECT_OVERWRITE_OWNER_SELECTOR, DIRECT_MIXED_APPEND_OWNER_SELECTOR, DIRECT_MIXED_UPDATE_OWNER_SELECTOR,
            DIRECT_MIXED_OVERWRITE_OWNER_SELECTOR, DIRECT_ISO_WEEK_OVERWRITE_OWNER_SELECTOR,
            SEAL_TRUST_SELECTOR, REOPEN_TRUST_SELECTOR, SHIPPING_CANCEL_SELECTOR, DURABLE_V4_RESOLVER_SELECTOR,
            SHARED_SETUP_SELECTOR, SHARED_SETUP_NATIVE_TRANSACTION_SELECTOR, SHARED_SETUP_PREVIEW_SELECTOR)
        val selector = arguments?.getString("class")
        val admitted = when (targetContext.packageName) {
            PROFILE_OVERLAP_PACKAGE -> selector == PROFILE_OVERLAP_SELECTOR
            COMPOSER_DRAFT_PACKAGE -> selector == COMPOSER_DRAFT_SELECTOR
            ARCHIVE_ENDPOINT_ATTENTION_PACKAGE -> selector == ARCHIVE_ENDPOINT_ATTENTION_SELECTOR
            PACKAGE -> selector in allowed
            else -> false
        }
        check(admitted) { "Only one named synthetic selector is admitted" }
        if (selector == SEAL_TRUST_SELECTOR || selector == REOPEN_TRUST_SELECTOR) {
            val trial = arguments?.getString("trustTrial")
            check(trial != null && DirectTrustStoreCustodyTest.TRUST_TRIAL.matches(trial)) {
                "An explicit synthetic trust trial identifier is required"
            }
        }
        super.onCreate(arguments)
    }
    companion object {
        const val PACKAGE = "com.healthmd.migration.plannerconformance.test"
        const val PROFILE_OVERLAP_PACKAGE = "com.healthmd.migration.profileoverlap.test"
        const val COMPOSER_DRAFT_PACKAGE = "com.healthmd.migration.composerdraft.test"
        const val ARCHIVE_ENDPOINT_ATTENTION_PACKAGE = "com.healthmd.migration.archiveendpointattention.test"
        const val ARCHIVE_ENDPOINT_ATTENTION_SELECTOR = "com.healthmd.migration.plannerconformance.ArchiveEndpointAttentionHermesTest#comparesNativeStreakThroughPackagedHermes"
        const val COMPOSER_DRAFT_SELECTOR = "com.healthmd.migration.plannerconformance.ComposerDraftHermesTest#comparesNativeDraftThroughPackagedHermes"
        const val SHARED_SETUP_SELECTOR = "com.healthmd.migration.plannerconformance.SharedSetupCandidateHermesTest#matchesCanonicalCandidatesAndRefusals"
        const val SHARED_SETUP_NATIVE_TRANSACTION_SELECTOR = "com.healthmd.migration.plannerconformance.SharedSetupNativeTransactionHermesTest#observesNativeCommitsRollbackAndUndoInPackagedHermes"
        const val SHARED_SETUP_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.SharedSetupPreviewHermesTest#comparesOrdinaryNativePreviewThroughPackagedHermes"
        const val PROFILE_OVERLAP_SELECTOR = "com.healthmd.migration.plannerconformance.ProfileOverlapHermesTest#comparesNativeRowsThroughPackagedHermes"
        const val DURABLE_V4_RESOLVER_SELECTOR = "com.healthmd.migration.plannerconformance.DurableFolderResolverTest#realDurableManagerFindsPublishedCsvAfterWrappedRenameReplyIsLost"
        const val SHIPPING_CANCEL_SELECTOR = "com.healthmd.migration.plannerconformance.ShippingCancellationHermesTest#pendingNativeCallbackCancellationPreservesThePackagedHost"
        const val SEAL_TRUST_SELECTOR = "com.healthmd.migration.plannerconformance.DirectTrustStoreCustodyTest#sealSyntheticTrustInIsolatedKeyStore"
        const val REOPEN_TRUST_SELECTOR = "com.healthmd.migration.plannerconformance.DirectTrustStoreCustodyTest#reopenSyntheticTrustThenForgetOwnedState"
        const val ISOLATED_FOLDER_PREVIEW_CANDIDATE_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#isolatedFolderPreviewCandidateUsesPackagedHermesOnlyWithinPreviewScope"
        const val STEP_FORMAT_FAMILY_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshStepFormatFamilyMatchesAllFortyFiveNativePlansThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_METADATA_OFF_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshMetadataDisabledStepFormatFamilyMatchesThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_ISO_WEEK_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedSavedIsoWeekStepFormatFamilyMatchesThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_ISO_WEEK_ROLLOVER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedSavedIsoWeekRolloverSingleDaysMatchThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_YEAR_MONTH_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedSavedYearMonthStepFormatFamilyMatchesThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_YEAR_MONTH_ALL_FORMATS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedSavedYearMonthAllFourStepFormatsMatchThroughPackagedHermes"
        const val STEP_FORMAT_FAMILY_YEAR_AND_MONTH_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedSavedYearAndMonthStepFormatFamiliesMatchThroughPackagedHermes"
        const val METADATA_PAIR_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshMetadataDisabledMarkdownAndJsonMatchThroughPackagedHermes"
        const val UPDATE_PAYLOAD_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshForegroundUpdateComparesOnlyGeneratedPayloadsThroughPackagedHermes"
        const val JOURNAL_PAIR_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshJournalMarkdownAndJsonMatchThroughPackagedHermes"
        const val SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#nativePlannerReachesPackagedHermesWithFrozenCapture"
        const val WEEK_FOLDER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#nativePlannerPreservesIsoWeekFolderWithFrozenCapture"
        const val QUALIFIED_SHADOW_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesOnlyTheFrozenForegroundDay"
        const val METADATA_DISABLED_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#nativePlannerOmitsMarkdownMetadataWithFrozenCapture"
        const val QUALIFIED_FOUR_FORMAT_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesBothFrozenFourFormatMetadataSettings"
        const val QUALIFIED_MARKDOWN_ONLY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshMarkdownOnlyThroughPackagedHermes"
        const val QUALIFIED_CUSTOM_DATE_KEY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshCustomDateKeyThroughPackagedHermes"
        const val SCHEDULED_FIRST_CAPTURE_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFirstScheduledCaptureThroughPackagedHermes"
        const val SCHEDULED_MIXED_BODY_FORMAT_MASKS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesScheduledMixedBodyFormatMasksThroughPackagedHermes"
        const val SCHEDULED_MIXED_BODY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshScheduledMixedBodyThroughPackagedHermes"
        const val SCHEDULED_SINGLETON_FAMILY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshScheduledSingletonFamilyThroughPackagedHermes"
        const val SCHEDULED_TWO_DAY_RANGE_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshScheduledRangeConsumesBothOriginalDaysThroughPackagedHermes"
        const val TODAY_REFRESH_SLOTS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedTodayRefreshSlotsPreserveBothNativePlansThroughPackagedHermes"
        const val SCHEDULED_MIXED_BODY_DRIVE_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#packagedHermesScheduledMixedBodyDriveMatchesBothNativePlans"
        const val SCHEDULED_DRIVE_RENDERER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#packagedHermesScheduledDriveMatchesBothNativeOverwritePlans"
        const val FOREGROUND_GATEWAY_RENDERER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshGatewayRendererMatchesBothNativePlansThroughPackagedHermes"
        const val FOREGROUND_MIXED_BODY_GATEWAY_RENDERER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshMixedBodyGatewayRendererMatchesBothNativePlansThroughPackagedHermes"
        const val FOREGROUND_RICH_SUMMARY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshRichSummaryMatchesAllThreeNativePlansThroughPackagedHermes"
        const val FOREGROUND_RICH_FORMAT_FAMILY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshRichSummaryFormatMasksMatchThroughPackagedHermes"
        const val FOREGROUND_RICH_METADATA_OFF_FORMAT_FAMILY_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshRichSummaryWithoutMetadataFormatMasksMatchThroughPackagedHermes"
        const val EXPLICIT_SPARSE_V5_FRAMED_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#explicitFreshSparseV5FramedCandidateMatchesPackagedHermes"
        const val EXPLICIT_SPARSE_V5_JSON_CSV_SELECTOR = "com.healthmd.migration.plannerconformance.SparseV5JsonCsvHermesTest#explicitFreshSparseV5JsonCsvCandidateMatchesPackagedHermes"
        const val ANALYTICAL_V7_BODY_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeBodyPreviewMatchesPackagedHermesAndRetires"
        const val ANALYTICAL_V7_FOUR_FORMAT_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeFourFormatPreviewMatchesPackagedHermesAndRetires"
        const val ANALYTICAL_V7_METADATA_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeMetadataPreviewMatchesPackagedHermesAndRetires"
        const val ANALYTICAL_V7_APPEND_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeAppendPreviewMatchesPackagedHermesAndRetires"
        const val ANALYTICAL_V7_UPDATE_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeUpdatePreviewMatchesPackagedHermesAndRetires"
        const val ANALYTICAL_V7_APPEND_WRITER_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7ExistingWriterHermesTest#nativeAppendPublishesThenMatchesPackagedHermes"
        const val ANALYTICAL_V7_UPDATE_WRITER_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7ExistingWriterHermesTest#nativeUpdatePublishesThenMatchesPackagedHermes"
        const val ANALYTICAL_V7_EXPANSION_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.AnalyticalV7BodyPreviewHermesTest#nativeExpansionPreviewMatchesPackagedHermesAndRetires"
        const val EXPLICIT_WAKE_DATE_V6_PREVIEW_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#explicitWakeDateV6PreviewCandidateMatchesPackagedHermes"
        const val QUALIFIED_FRESH_BERLIN_DETAIL_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshBerlinDetailMatchesAllFourNativePlansThroughPackagedHermes"
        const val FOREGROUND_RICH_METADATA_OFF_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshRichSummaryWithoutMetadataMatchesThroughPackagedHermes"
        const val JOURNAL_FILENAME_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesSavedJournalFilenameThroughPackagedHermes"
        const val JOURNAL_ALTERNATE_FOUR_FORMATS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshAlternateJournalAllFourFormatsMatchThroughPackagedHermes"
        const val GROUPED_DETAIL_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshGroupedDetailThroughPackagedHermes"
        const val FOREGROUND_GROUPED_GRANULAR_METADATA_OFF_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshFourFormatGranularMetadataOffMatchesThroughPackagedHermes"
        const val FOREGROUND_BOUNDED_GROUPED_GRANULAR_MASK_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshGroupedGranularFormatMasksMatchThroughPackagedHermes"
        const val FOREGROUND_BOUNDED_GROUPED_GRANULAR_JSON_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshGroupedGranularJsonMatchesNativePlanThroughPackagedHermes"
        const val FOREGROUND_BOUNDED_GROUPED_GRANULAR_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshGroupedGranularVariantsMatchThroughPackagedHermes"
        const val RICH_ALIASES_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshRichAliasesThroughPackagedHermes"
        const val FOREGROUND_APPEND_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshForegroundAppendOwnerComparesOnlyPayloadThroughPackagedHermes"
        const val FORMAT_SUBSETS_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesAllForegroundFormatSubsetsThroughPackagedHermes"
        const val FRESH_CAPTURE_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshUnlabeledHistoricalCapture"
        const val QUALIFIED_MANUAL_BERLIN_DETAIL_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshManualBerlinDetailThroughPackagedHermes"
        const val QUALIFIED_MANUAL_BERLIN_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshManualBerlinSummaryThroughPackagedHermes"
        const val QUALIFIED_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshManualArtifactThroughPackagedHermes"
        const val QUALIFIED_MIXED_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshMixedBodyManualArtifactThroughPackagedHermes"
        const val QUALIFIED_NO_DATA_RANGE_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshStepsNoDataManualRangeThroughPackagedHermes"
        const val QUALIFIED_NO_DATA_RANGE_CANCEL_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiRangeCallerCancellationClosesOpenedPackagedHermes"
        const val QUALIFIED_TWO_SUCCESS_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshTwoSuccessManualRangeThroughPackagedHermes"
        const val QUALIFIED_THREE_DAY_INTERIOR_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshThreeDayInteriorNoDataThroughPackagedHermes"
        const val QUALIFIED_EIGHT_DAY_DEFAULT_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesFreshEightDayDefaultSplitThroughPackagedHermes"
        const val QUALIFIED_MANUAL_API_CONTIGUOUS_SUCCESS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedApiPlannerComparesContiguousSuccessfulRangesThroughPackagedHermes"
        const val QUALIFIED_SCHEDULED_MIXED_BODY_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedScheduledMixedBodyComparesCreatedJournalThroughPackagedHermes"
        const val QUALIFIED_SCHEDULED_CREATED_API_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedScheduledCreatedJournalComparesEightDayNativePlanThroughPackagedHermes"
        const val FRESH_LOS_ANGELES_PAIR_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedFreshLosAngelesMarkdownAndJsonMatchThroughPackagedHermes"
        const val THREE_DAY_STEPS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedManualThreeDayStepsMarkdownAndJsonMatchThroughPackagedHermes"
        const val STEP_RANGE_MASKS_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedManualTwoDayStepMasksAndNoDataEdgesMatchThroughPackagedHermes"
        const val LOS_ANGELES_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshLosAngelesUntimedOwnerDay"
        const val PERSISTED_WORKOUT_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshPersistedWorkoutOwnerDay"
        const val MIXED_BODY_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshMixedBodyOwnerDay"
        const val DIRECT_APPEND_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectAppendThroughPackagedHermes"
        const val DIRECT_UPDATE_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectUpdateThroughPackagedHermes"
        const val DIRECT_OVERWRITE_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectOverwriteThroughPackagedHermes"
        const val DIRECT_MIXED_APPEND_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectMixedBodyAppendThroughPackagedHermes"
        const val DIRECT_MIXED_UPDATE_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectMixedBodyUpdateThroughPackagedHermes"
        const val DIRECT_MIXED_OVERWRITE_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectMixedBodyOverwriteThroughPackagedHermes"
        const val DIRECT_ISO_WEEK_OVERWRITE_OWNER_SELECTOR = "com.healthmd.migration.plannerconformance.PlannerHermesBoundaryTest#qualifiedBuildObservesFreshDirectIsoWeekOverwriteThroughPackagedHermes"
    }
}
