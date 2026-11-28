package com.healthmd.di

import android.content.Context
import com.healthmd.data.export.APIExportClient
import com.healthmd.data.export.ForegroundScopedNightNoteShadow
import com.healthmd.data.export.APIExportCredentialStore
import com.healthmd.data.export.APIExportUploader
import com.healthmd.data.export.CsvExporter
import com.healthmd.data.export.EncryptedAPIExportCredentialStore
import com.healthmd.data.export.JsonExporter
import com.healthmd.data.export.MarkdownExporter
import com.healthmd.data.export.ObsidianBasesExporter
import com.healthmd.data.export.RawSnapshotExportRunner
import com.healthmd.data.export.RawSnapshotService
import com.healthmd.data.drive.EncryptedGoogleDriveAccountAuthorityStore
import com.healthmd.data.drive.GoogleDriveAccessTokenProvider
import com.healthmd.data.drive.GoogleDriveAccountAuthorityStore
import com.healthmd.data.drive.GoogleDriveApi
import com.healthmd.data.drive.GoogleDriveAuthorizationManager
import com.healthmd.data.drive.OkHttpGoogleDriveApi
import com.healthmd.data.storage.ExportRepositoryImpl
import com.healthmd.data.storage.FileExportManager
import com.healthmd.data.storage.ScheduledFolderExportJournalStore
import com.healthmd.domain.exportengine.AndroidShadowExportEvidenceRecorder
import com.healthmd.domain.exportengine.QualifiedForegroundV5BoundShadow
import com.healthmd.domain.exportengine.QualifiedForegroundTypeScriptShadow
import com.healthmd.domain.exportengine.QualifiedAnalyticalV7FolderShadow
import com.healthmd.domain.exportengine.ForegroundV5DestinationComparison
import com.healthmd.domain.exportengine.FolderPreviewPlanCandidate
import com.healthmd.domain.exportengine.QualifiedWakeDateV6PreviewShadow
import com.healthmd.domain.exportengine.QualifiedScheduledFolderTypeScriptShadow
import com.healthmd.domain.exportengine.ShadowExportDiagnosticSink
import com.healthmd.domain.repository.ExportRepository
import com.healthmd.domain.repository.SettingsRepository
import com.healthmd.rawexport.RawSnapshotApiClient
import dagger.Module
import dagger.Provides
import dagger.hilt.InstallIn
import dagger.hilt.android.qualifiers.ApplicationContext
import dagger.hilt.components.SingletonComponent
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit
import javax.inject.Singleton

@Module
@InstallIn(SingletonComponent::class)
object ExportModule {

    @Provides
    @Singleton
    fun provideMarkdownExporter(): MarkdownExporter = MarkdownExporter()

    @Provides
    @Singleton
    fun provideJsonExporter(): JsonExporter = JsonExporter()

    @Provides
    @Singleton
    fun provideCsvExporter(): CsvExporter = CsvExporter()

    @Provides
    @Singleton
    fun provideObsidianBasesExporter(): ObsidianBasesExporter = ObsidianBasesExporter()

    @Provides
    @Singleton
    fun provideFileExportManager(@ApplicationContext context: Context): FileExportManager =
        FileExportManager(context)

    @Provides
    @Singleton
    fun provideAPIExportHttpClient(): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .callTimeout(90, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    @Provides
    @Singleton
    fun provideAPIExportUploader(client: APIExportClient): APIExportUploader = client

    @Provides
    @Singleton
    fun provideRawSnapshotApiClient(client: OkHttpClient): RawSnapshotApiClient =
        RawSnapshotApiClient(client)

    @Provides
    @Singleton
    fun provideRawSnapshotService(runner: RawSnapshotExportRunner): RawSnapshotService = runner

    @Provides
    @Singleton
    fun provideGoogleDriveApi(client: OkHttpClient): GoogleDriveApi = OkHttpGoogleDriveApi(client)

    @Provides
    @Singleton
    fun provideGoogleDriveAccountAuthorityStore(
        store: EncryptedGoogleDriveAccountAuthorityStore,
    ): GoogleDriveAccountAuthorityStore = store

    @Provides
    @Singleton
    fun provideGoogleDriveAccessTokenProvider(
        manager: GoogleDriveAuthorizationManager,
    ): GoogleDriveAccessTokenProvider = manager

    @Provides
    @Singleton
    fun provideAPIExportCredentialStore(
        store: EncryptedAPIExportCredentialStore,
    ): APIExportCredentialStore = store

    @Provides
    @Singleton
    fun provideSavedAPIEndpointPersistence(
        store: EncryptedAPIExportCredentialStore,
    ): com.healthmd.data.export.SavedAPIEndpointPersistence = store

    @Provides
    fun provideEndpointBindingOps(
        ops: com.healthmd.data.settings.ProfileEndpointBindingOps,
    ): com.healthmd.data.settings.EndpointBindingOps = ops

    @Provides
    @Singleton
    fun provideShadowExportDiagnosticSink(
        recorder: AndroidShadowExportEvidenceRecorder,
    ): ShadowExportDiagnosticSink = recorder

    @Provides
    @Singleton
    fun provideExportRepository(
        @ApplicationContext context: Context,
        fileExportManager: FileExportManager,
        markdownExporter: MarkdownExporter,
        jsonExporter: JsonExporter,
        csvExporter: CsvExporter,
        obsidianBasesExporter: ObsidianBasesExporter,
        settingsRepository: SettingsRepository,
        scheduledFolderJournalStore: ScheduledFolderExportJournalStore,
        diagnosticSink: ShadowExportDiagnosticSink,
        evidenceRecorder: AndroidShadowExportEvidenceRecorder,
    ): ExportRepository = ExportRepositoryImpl(
        fileExportManager = fileExportManager,
        markdownExporter = markdownExporter,
        jsonExporter = jsonExporter,
        csvExporter = csvExporter,
        obsidianBasesExporter = obsidianBasesExporter,
        settingsRepository = settingsRepository,
        scheduledFolderJournalStore = scheduledFolderJournalStore,
        diagnosticSink = diagnosticSink,
        typeScriptShadowObserver = QualifiedForegroundTypeScriptShadow.productionObserver(context),
        legacyForegroundAppendShadowObserver = QualifiedForegroundTypeScriptShadow.productionAppendObserver(context),
        legacyForegroundUpdatePayloadShadowObserver = QualifiedForegroundTypeScriptShadow.productionUpdatePayloadObserver(context),
        foregroundScopedNightNoteShadow = ForegroundScopedNightNoteShadow.production(context),
        scheduledFolderTypeScriptShadowObserver = QualifiedScheduledFolderTypeScriptShadow.productionObserver(context),
        foregroundRichSummaryTypeScriptShadowObserver =
            QualifiedForegroundTypeScriptShadow.productionRichSummaryObserver(context),
        foregroundCapturedV5ShadowObserver = QualifiedForegroundV5BoundShadow.productionCapturedObserver(
            context, evidenceRecorder::recordV5Overwrite,
        ),
        wakeDateV6PreviewShadowObserver = QualifiedWakeDateV6PreviewShadow.productionObserver(context),
        analyticalV7FolderObserver = QualifiedAnalyticalV7FolderShadow.productionObserver(context),
        v5DestinationObserver = ForegroundV5DestinationComparison.productionObserver(context, evidenceRecorder::recordV5Destination),
        syntheticV5PreviewCandidate = { FolderPreviewPlanCandidate.productionSyntheticV5(context) },
        syntheticV6PreviewCandidate = { FolderPreviewPlanCandidate.productionSyntheticV6(context) },
        syntheticV7PreviewCandidate = { FolderPreviewPlanCandidate.productionSyntheticV7(context) },
    )
}
