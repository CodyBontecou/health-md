package com.healthmd.presentation.clinic

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import com.healthmd.presentation.navigation.SubRoutes
import kotlinx.coroutines.flow.first

/**
 * The app before its own setup, opened from a clinic link: only the clinic's pages. [focused] once
 * joined ([com.healthmd.data.clinic.ClinicFocusedMode]); otherwise closing the link ([onLinkClosed])
 * goes on to the normal setup.
 */
@Composable
fun ClinicFocusedRoot(
    viewModel: ClinicAccessViewModel,
    focused: Boolean,
    joinCode: String?,
    opensSync: Boolean,
    onOpened: (link: Boolean) -> Unit,
    onLinkClosed: () -> Unit,
) {
    val navController = rememberNavController()
    var joining by rememberSaveable { mutableStateOf(false) }
    LaunchedEffect(joinCode, opensSync) {
        val route = when {
            joinCode != null -> SubRoutes.clinicJoin(joinCode)
            opensSync -> SubRoutes.CLINIC_SYNC
            else -> return@LaunchedEffect
        }
        navController.currentBackStackEntryFlow.first()
        navController.navigate(route) { launchSingleTop = true }
        onOpened(joinCode != null)
    }
    // Done, "Not now" and Back all return to the first page.
    LaunchedEffect(navController) {
        navController.currentBackStackEntryFlow.collect { entry ->
            if (entry.destination.route == SubRoutes.CLINIC_JOIN) joining = true
            else if (joining && entry.destination.route == SubRoutes.CLINIC_ACCESS) { joining = false; onLinkClosed() }
        }
    }
    val leavePage: () -> Unit = { navController.popBackStack(SubRoutes.CLINIC_ACCESS, inclusive = false) }
    NavHost(navController, startDestination = SubRoutes.CLINIC_ACCESS) {
        composable(SubRoutes.CLINIC_ACCESS) {
            ClinicAccessScreen(onDone = leavePage, viewModel = viewModel, focused = true,
                onOpenInvitation = { code -> navController.navigate(SubRoutes.clinicJoin(code)) },
                onOpenManaged = { navController.navigate(SubRoutes.CLINIC_MANAGED) { launchSingleTop = true } })
        }
        composable(SubRoutes.CLINIC_JOIN, arguments = listOf(navArgument("code") {
            type = NavType.StringType; nullable = true; defaultValue = null
        })) { ClinicJoinScreen(onDone = leavePage) }
        composable(SubRoutes.CLINIC_MANAGED) { ClinicChoicesScreen(onBack = { navController.popBackStack() }, viewModel = viewModel) }
        composable(SubRoutes.CLINIC_SYNC) { ClinicSyncScreen(onDone = { navController.popBackStack() }, viewModel = viewModel) }
    }
}
