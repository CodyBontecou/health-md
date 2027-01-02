package com.healthmd.presentation.onboarding

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.core.content.ContextCompat
import androidx.hilt.navigation.compose.hiltViewModel
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.healthmd.R
import com.healthmd.data.health.HealthConnectIntentLauncher
import com.healthmd.data.health.HealthConnectLaunchResult
import com.healthmd.data.health.HealthConnectManager
import com.healthmd.data.health.tryLaunchHealthConnectPermissions
import com.healthmd.data.drive.GoogleDriveAuthorizationAction
import com.healthmd.presentation.common.HealthConnectActionError
import com.healthmd.presentation.drive.GoogleDrivePrivacyDisclosureDialog
import com.healthmd.presentation.drive.GoogleDriveViewModel
import com.healthmd.presentation.endpoints.APIEndpointSheet
import com.healthmd.presentation.endpoints.APIEndpointsViewModel
import com.healthmd.presentation.export.ExportUiState
import com.healthmd.presentation.export.ExportViewModel
import com.healthmd.presentation.theme.GeistMotion
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

private enum class PendingPermission { PACKS, BACKGROUND }

/**
 * Onboarding v2 (Welcome → Packs → Health Connect → Folder → First note → Make it daily).
 * It configures the existing default automation ("Daily note"), writes the last seven days
 * with the single free export through the normal export pipeline, and offers the trial only
 * after the user has seen their notes. Completion lands on Automations.
 */
@Composable
fun OnboardingScreen(
    onComplete: () -> Unit,
    onUseSharedSetup: () -> Unit = {},
    initialStep: OnboardingStep = OnboardingStep.WELCOME,
    viewModel: OnboardingViewModel = hiltViewModel(),
    exportViewModel: ExportViewModel = hiltViewModel(),
    endpointsViewModel: APIEndpointsViewModel = hiltViewModel(),
    driveViewModel: GoogleDriveViewModel = hiltViewModel(),
) {
    val state by viewModel.uiState.collectAsStateWithLifecycle()
    val exportState by exportViewModel.uiState.collectAsStateWithLifecycle()
    val endpointSheet by endpointsViewModel.sheet.collectAsStateWithLifecycle()
    val driveState by driveViewModel.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val healthConnectManager = remember { HealthConnectManager(context) }
    val intentLauncher = remember { HealthConnectIntentLauncher(context) }

    var appliedInitialStep by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(Unit) {
        if (!appliedInitialStep) {
            appliedInitialStep = true
            if (initialStep != OnboardingStep.WELCOME) viewModel.goTo(initialStep)
        }
    }

    var pendingPermission by remember { mutableStateOf<PendingPermission?>(null) }
    var pendingRequest by remember { mutableStateOf<Set<String>>(emptySet()) }
    var afterBackground by remember { mutableStateOf<(() -> Unit)?>(null) }
    val permissionLauncher = rememberLauncherForActivityResult(healthConnectManager.getPermissionContract()) { granted ->
        when (pendingPermission) {
            PendingPermission.PACKS -> viewModel.onPackPermissionsResult(pendingRequest, granted)
            // A denied background grant leaves the schedule to report its own repair notice.
            PendingPermission.BACKGROUND -> afterBackground?.invoke()
            null -> viewModel.refreshPermissions()
        }
        pendingPermission = null
        pendingRequest = emptySet()
        afterBackground = null
        exportViewModel.refreshPermissions()
    }

    // The trial timeline promises a reminder before the first charge, which needs notifications.
    // The answer never blocks the trial: the purchase continues either way.
    var afterNotificationPrompt by remember { mutableStateOf<(() -> Unit)?>(null) }
    val notificationLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        afterNotificationPrompt?.invoke()
        afterNotificationPrompt = null
    }
    val withNotificationPrompt: (() -> Unit) -> Unit = { action ->
        val needsPrompt = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        if (!needsPrompt) {
            action()
        } else {
            afterNotificationPrompt = action
            if (runCatching { notificationLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) }.isFailure) {
                afterNotificationPrompt = null
                action()
            }
        }
    }

    val uriHandler = LocalUriHandler.current
    var advanceAfterFolder by remember { mutableStateOf(true) }
    val folderPicker = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        uri?.let { viewModel.onFolderSelected(it, advance = advanceAfterFolder) }
    }
    val pickFolder: (Boolean) -> Unit = { advance ->
        advanceAfterFolder = advance
        viewModel.clearFolderError()
        runCatching { folderPicker.launch(documentsFolder()) }
    }

    // Google Drive (PR #138): privacy disclosure → Google consent + folder Picker → bind. The
    // Drive view model owns authorization; onboarding binds the result to the Daily note.
    var showDrivePrivacy by rememberSaveable { mutableStateOf(false) }
    var driveConnectRequested by rememberSaveable { mutableStateOf(false) }
    val driveLauncher = rememberLauncherForActivityResult(ActivityResultContracts.StartIntentSenderForResult()) { result ->
        driveViewModel.finish(result.data)
    }
    val connectDrive: () -> Unit = {
        viewModel.clearDriveError()
        showDrivePrivacy = true
    }
    LaunchedEffect(driveConnectRequested, driveState.busy, driveState.destination, driveState.error) {
        if (!driveConnectRequested || driveState.busy) return@LaunchedEffect
        val error = driveState.error
        val destination = driveState.destination
        when {
            error != null -> {
                driveConnectRequested = false
                driveViewModel.clearError()
                viewModel.onDriveConnectFailed(error)
            }
            destination != null -> {
                driveConnectRequested = false
                viewModel.onDriveConnected(destination)
            }
        }
    }
    if (showDrivePrivacy) {
        GoogleDrivePrivacyDisclosureDialog(
            readiness = driveState.readiness,
            onConnect = {
                showDrivePrivacy = false
                driveConnectRequested = true
                viewModel.onDriveConnectStarted()
                // Connect and Change always pick a folder; a different folder becomes a new destination.
                driveViewModel.begin(replaceDestination = true) { action ->
                    if (action is GoogleDriveAuthorizationAction.Launch) {
                        runCatching {
                            driveLauncher.launch(IntentSenderRequest.Builder(action.pendingIntent.intentSender).build())
                        }.onFailure { viewModel.onDriveConnectFailed(com.healthmd.data.drive.GoogleDriveErrorId.REAUTHORIZATION_REQUIRED) }
                    }
                }
            },
            onDismiss = { showDrivePrivacy = false },
        )
    }

    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                viewModel.refreshPermissions()
                exportViewModel.refreshPermissions()
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    // Anonymous setup counts (Play): each step records once when it appears.
    LaunchedEffect(state.step) { viewModel.onStepShown(state.step) }

    // Make it daily has no Back: the export already happened. Other steps step back in place.
    BackHandler(enabled = state.step != OnboardingStep.WELCOME) {
        viewModel.back()
    }

    val connectHealth: () -> Unit = {
        viewModel.clearHealthConnectActionError()
        when {
            !state.healthConnectAvailable -> if (intentLauncher.openInstallOrUpdate() == HealthConnectLaunchResult.FAILED) {
                viewModel.reportHealthConnectActionError(HealthConnectActionError.INSTALL_LAUNCH_FAILED)
            }
            state.healthConnectNeedsSetup -> if (intentLauncher.openSettings() == HealthConnectLaunchResult.FAILED) {
                viewModel.reportHealthConnectActionError(HealthConnectActionError.SETTINGS_LAUNCH_FAILED)
            }
            else -> {
                val request = viewModel.packPermissions()
                pendingPermission = PendingPermission.PACKS
                pendingRequest = request
                if (!tryLaunchHealthConnectPermissions(request, permissionLauncher::launch)) {
                    pendingPermission = null
                    pendingRequest = emptySet()
                    viewModel.reportHealthConnectActionError(HealthConnectActionError.PERMISSION_REQUEST_FAILED)
                }
            }
        }
    }

    /** "Make it daily" asks for background read first, then continues regardless of the answer. */
    val withBackgroundAccess: (() -> Unit) -> Unit = { action ->
        scope.launch {
            val missing = viewModel.missingBackgroundPermissions()
            if (missing.isEmpty()) {
                action()
            } else {
                pendingPermission = PendingPermission.BACKGROUND
                afterBackground = action
                if (!tryLaunchHealthConnectPermissions(missing, permissionLauncher::launch)) {
                    pendingPermission = null
                    afterBackground = null
                    action()
                }
            }
        }
    }

    // Onboarding's save is an ordinary manual export of the seven days: the export view model
    // applies paid access, history and accounting as Export now, except that first-run setup's
    // save doesn't use the one free export.
    var saveRequested by rememberSaveable { mutableStateOf(false) }
    var sawExporting by remember { mutableStateOf(false) }
    var saveFailed by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(saveRequested, exportState.isExporting, exportState.lastResult, exportState.frontmatterKeyConflict) {
        if (!saveRequested) return@LaunchedEffect
        if (exportState.isExporting) sawExporting = true
        val result = exportState.lastResult
        when {
            exportState.frontmatterKeyConflict -> {
                exportViewModel.dismissFrontmatterKeyConflict()
                saveRequested = false
                saveFailed = true
            }
            !exportState.isExporting && result != null -> {
                saveRequested = false
                exportViewModel.dismissResult()
                if (result.successCount > 0) viewModel.onNotesSaved(result.successCount) else saveFailed = true
            }
        }
    }
    LaunchedEffect(saveRequested) {
        if (!saveRequested) return@LaunchedEffect
        // startExport can decline before it begins (e.g. access re-verification); don't spin forever.
        delay(SAVE_START_TIMEOUT_MS)
        if (saveRequested && !sawExporting && !exportViewModel.uiState.value.isExporting) {
            saveRequested = false
            saveFailed = true
        }
    }

    val firstNoteAction = firstNoteAction(state, exportState)
    val saveNotes: () -> Unit = {
        val days = (state.note as? NotePreviewState.Ready)?.days.orEmpty()
        if (days.isNotEmpty()) {
            saveFailed = false
            sawExporting = false
            exportViewModel.dismissResult()
            exportViewModel.setDateRange(days.first().date, days.last().date)
            saveRequested = true
            exportViewModel.startExport(fromSetup = true)
        }
    }

    endpointSheet?.let { sheet ->
        APIEndpointSheet(
            state = sheet,
            onUpdate = endpointsViewModel::update,
            onTest = endpointsViewModel::testConnection,
            onSave = { endpointsViewModel.save(onSaved = viewModel::onEndpointSaved) },
            onDismiss = endpointsViewModel::dismiss,
            onRequestDelete = endpointsViewModel::requestDelete,
            onDelete = { endpointsViewModel.delete() },
        )
    }

    AnimatedContent(
        targetState = state.step,
        transitionSpec = { fadeIn(tween(GeistMotion.stateChange)) togetherWith fadeOut(tween(GeistMotion.stateChange)) },
        label = "onboardingStep",
    ) { step ->
        when (step) {
            OnboardingStep.WELCOME -> WelcomeStep(onStart = viewModel::next, onUseSharedSetup = onUseSharedSetup)
            OnboardingStep.PACKS -> PacksStep(
                selected = state.selectedPacks,
                unavailable = state.unavailablePacks,
                onToggle = viewModel::togglePack,
                onToggleAll = viewModel::toggleAllPacks,
                onContinue = viewModel::confirmPacks,
                onBack = { viewModel.back() },
            )
            OnboardingStep.HEALTH -> HealthStep(
                selected = state.selectedPacks,
                healthConnectAvailable = state.healthConnectAvailable,
                needsSetup = state.healthConnectNeedsSetup,
                actionError = state.healthConnectActionError,
                onDismissError = viewModel::clearHealthConnectActionError,
                onConnect = connectHealth,
                onSkip = viewModel::skipHealth,
                onBack = { viewModel.back() },
            )
            OnboardingStep.FOLDER -> FolderStep(
                destination = state.destination,
                folderName = state.folderName?.takeIf { state.folderUri != null },
                subfolder = state.subfolder,
                apiEndpoint = state.apiEndpoint,
                metricCount = state.metricCount,
                driveAvailable = state.driveAvailable,
                driveDestination = state.driveDestination,
                driveConnecting = state.driveConnecting || driveState.busy,
                driveError = state.driveError,
                onSelectDestination = { destination ->
                    viewModel.selectDestination(destination)
                    when {
                        destination == OnboardingDestination.API_ENDPOINT -> if (state.apiEndpoint == null) endpointsViewModel.openNew()
                        destination == OnboardingDestination.GOOGLE_DRIVE && state.driveAvailable ->
                            if (state.driveDestination == null) connectDrive()
                        state.folderUri == null -> pickFolder(true)
                    }
                },
                onConnectDrive = connectDrive,
                onPickFolder = { pickFolder(true) },
                onAddEndpoint = endpointsViewModel::openNew,
                onEditEndpoint = { state.apiEndpoint?.let { endpointsViewModel.openEdit(it.id) } },
                onContinue = viewModel::continueFromFolder,
                onSkip = viewModel::skipFolder,
                onBack = { viewModel.back() },
            )
            OnboardingStep.FIRST_NOTE -> FirstNoteStep(
                note = state.note,
                selectedDay = state.selectedDay,
                showRaw = state.showRaw,
                action = firstNoteAction,
                freeNote = firstNoteFreeText(state),
                isSaving = saveRequested,
                saveFailed = saveFailed,
                onSelectDay = viewModel::selectDay,
                onToggleRaw = viewModel::toggleRaw,
                onPrimary = {
                    when (firstNoteAction) {
                        is FirstNoteAction.Save -> saveNotes()
                        FirstNoteAction.ChooseFolder -> pickFolder(false)
                        FirstNoteAction.Finish, FirstNoteAction.FreeUsed -> viewModel.onNotesSaved(null)
                    }
                },
                onContinueWithoutSaving = viewModel::continueWithoutSaving,
                onCheckAgain = { viewModel.loadFirstNote() },
                onOpenGuide = { runCatching { uriHandler.openUri(CONNECT_GUIDE_URL) } },
                onBack = { viewModel.back() },
            )
            OnboardingStep.DAILY -> {
            var confirmLifetime by rememberSaveable { mutableStateOf(false) }
            val startPurchase = {
                viewModel.clearPurchaseError()
                withNotificationPrompt {
                    withBackgroundAccess {
                        viewModel.registerTrialCompletion(onComplete)
                        context.findActivity()?.let(viewModel::startDailyPurchase)
                    }
                }
            }
            if (confirmLifetime) {
                com.healthmd.presentation.paywall.LifetimeWarningDialog(
                    onConfirm = { confirmLifetime = false; startPurchase() },
                    onDismiss = { confirmLifetime = false },
                )
            }
            DailyStep(
                savedNoteCount = state.savedNoteCount,
                destinationLabel = state.destinationLabel,
                missingDestination = state.missingDestination,
                folderAccessFailed = state.folderAccessFailed,
                driveConnecting = state.driveConnecting || driveState.busy,
                driveError = state.driveError,
                // Sets the destination only: a purchase always needs its own tap afterwards.
                onSetDestination = { missing ->
                    when (missing) {
                        MissingDestination.FOLDER -> pickFolder(false)
                        MissingDestination.API_ENDPOINT -> endpointsViewModel.openNew()
                        MissingDestination.GOOGLE_DRIVE -> connectDrive()
                    }
                },
                healthConnected = state.hasPermissions,
                healthActionError = state.healthConnectActionError,
                onConnectHealth = connectHealth,
                onDismissHealthError = viewModel::clearHealthConnectActionError,
                offer = OnboardingFlow.dailyOffer(viewModel.distributionPolicy, state.hasPaidAccess),
                trialOffer = state.trialOffer,
                lifetimeOffer = state.lifetimeOffer,
                choice = state.dailyChoice,
                onChoose = viewModel::selectDailyChoice,
                purchasesAvailable = state.purchasesAvailable,
                isBusy = state.isPurchasing || state.isRestoring || state.isCompleting,
                isRestoring = state.isRestoring,
                errorMessage = OnboardingFlow.dailyErrorMessage(state.purchaseError, state.restoreAttempted),
                onStartTrial = {
                    val buysLifetime = state.dailyChoice == DailyChoice.LIFETIME && state.lifetimeOffer != null
                    if (buysLifetime && state.warnBeforeLifetime) confirmLifetime = true else startPurchase()
                },
                onRestore = viewModel::restorePurchases,
                onEnable = { withBackgroundAccess { viewModel.enableDailyAndFinish(onComplete) } },
                onNotNow = { viewModel.skipDaily(onComplete) },
            )
            }
        }
    }
}

private const val SAVE_START_TIMEOUT_MS = 15_000L

/** Where the picker opens on a new phone: Android refuses the storage root it would show otherwise. */
private fun documentsFolder(): Uri =
    DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents")

private const val CONNECT_GUIDE_URL = "https://healthmd.app/blog/what-is-health-connect/"

/** What saving costs, or null with paid access, where nothing is counted. */
@StringRes
internal fun firstNoteFreeText(state: OnboardingUiState): Int? = when {
    state.hasPaidAccess -> null
    state.setupExportAvailable -> R.string.onboarding_note_free_setup
    else -> R.string.onboarding_note_free
}

/** Chooses the First note primary action from the preview, destination and access. */
internal fun firstNoteAction(state: OnboardingUiState, exportState: ExportUiState): FirstNoteAction {
    val ready = state.note as? NotePreviewState.Ready ?: return FirstNoteAction.Finish
    if (!state.destinationReady) {
        // An API endpoint or Drive folder that isn't set up has nowhere to send: finish without exporting.
        return if (state.usesFolder) FirstNoteAction.ChooseFolder else FirstNoteAction.Finish
    }
    val canExport = state.hasPaidAccess || exportState.isPurchased || exportState.clinicDestinationAuthorized ||
        exportState.freeExportsRemaining > 0
    if (!canExport) return FirstNoteAction.FreeUsed
    return FirstNoteAction.Save(
        count = ready.days.count { it.hasNote },
        destination = state.destinationLabel.orEmpty(),
        sends = state.destination == OnboardingDestination.API_ENDPOINT,
    )
}

private tailrec fun Context.findActivity(): Activity? = when (this) {
    is Activity -> this
    is ContextWrapper -> baseContext.findActivity()
    else -> null
}
