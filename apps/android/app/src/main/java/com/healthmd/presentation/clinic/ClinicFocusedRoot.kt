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

/**
 * The app before its own setup, opened from a clinic link: only the clinic's pages. [focused] once
 * joined ([com.healthmd.data.clinic.ClinicFocusedMode]); before that, "Not now" is [onNotJoined],
 * which goes on to the normal setup.
 */
@Composable
fun ClinicFocusedRoot(
    viewModel: ClinicAccessViewModel,
    focused: Boolean,
    joinRequest: Pair<Long, String>?,
    syncRequestId: Long,
    onNotJoined: () -> Unit,
) {
    val navController = rememberNavController()
    var handled by rememberSaveable { mutableStateOf(listOf(0L, 0L)) }
    LaunchedEffect(joinRequest, syncRequestId) {
        val (join, sync) = handled
        val route = when {
            joinRequest != null && joinRequest.first > join -> SubRoutes.clinicJoin(joinRequest.second)
            syncRequestId > sync -> SubRoutes.CLINIC_SYNC
            else -> return@LaunchedEffect
        }
        handled = listOf(joinRequest?.first ?: join, syncRequestId)
        navController.navigate(route) { launchSingleTop = true }
    }
    val leavePage: () -> Unit = {
        navController.popBackStack(SubRoutes.CLINIC_ACCESS, inclusive = false)
        if (!focused) onNotJoined()
    }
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
