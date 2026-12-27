package com.healthmd.data.automationrun

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import com.google.common.truth.Truth.assertThat
import com.healthmd.data.history.ExportHistoryDatabase
import com.healthmd.domain.automationrun.AutomationRun
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import org.junit.After
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class RoomAutomationRunRepositoryTest {
    private lateinit var database: ExportHistoryDatabase
    private lateinit var repository: RoomAutomationRunRepository

    @Before
    fun setUp() {
        database = Room.inMemoryDatabaseBuilder(
            ApplicationProvider.getApplicationContext<Context>(),
            ExportHistoryDatabase::class.java,
        ).allowMainThreadQueries().build()
        repository = RoomAutomationRunRepository(database.automationRunDao())
    }

    @After
    fun tearDown() = database.close()

    @Test
    fun `keeps the twenty newest per automation, ties by run id descending`() = runTest {
        (1..25).forEach { repository.record(run("run-%04d".format(it), day = it)) }
        repository.record(run("run-x", automation = "auto-other", day = 1))

        val ids = repository.recent("auto-3f2a").first().map { it.runId }

        assertThat(ids).containsExactlyElementsIn((25 downTo 6).map { "run-%04d".format(it) }).inOrder()
        assertThat(repository.recent("auto-3f2a", limit = 5).first()).hasSize(5)
        assertThat(repository.recent("auto-other").first().map { it.runId }).containsExactly("run-x")
    }

    @Test
    fun `a retry of the same run replaces it and moves with its new finish time`() = runTest {
        repository.record(run("run-a", day = 1))
        repository.record(run("run-b", day = 2))
        repository.record(run("run-a", day = 3, sent = 2))

        val runs = repository.recent("auto-3f2a").first()

        assertThat(runs.map { it.runId }).containsExactly("run-a", "run-b").inOrder()
        assertThat(runs.first().sentDayCount).isEqualTo(2)
    }

    @Test
    fun `deleting an automation deletes only its runs`() = runTest {
        repository.record(run("run-a"))
        repository.record(run("run-b", automation = "auto-other"))

        repository.deleteAutomation("auto-3f2a")

        assertThat(repository.recent("auto-3f2a").first()).isEmpty()
        assertThat(repository.recent("auto-other").first()).hasSize(1)
    }

    @Test
    fun `a stored record that breaks a rule is dropped on read`() = runTest {
        database.automationRunDao().upsert(
            AutomationRunEntity("auto-3f2a", "run-bad", "2026-12-21T16:00:00Z", """{"schema":"healthmd.automation_run","schema_version":2}"""),
        )
        repository.record(run("run-good"))

        assertThat(repository.recent("auto-3f2a").first().map { it.runId }).containsExactly("run-good")
    }

    private fun run(id: String, automation: String = "auto-3f2a", day: Int = 1, sent: Int = 1): AutomationRun =
        AutomationRun.make(
            runId = id,
            automationId = automation,
            trigger = AutomationRun.Trigger.SCHEDULED,
            destination = AutomationRun.Destination.MYSELF_MD,
            finishedAt = "2026-12-%02dT16:00:00Z".format(day),
            metricCount = 12,
            artifacts = (1..sent).map { AutomationRun.Artifact("2026-11-%02d".format(it), AutomationRun.ArtifactResult.ACCEPTED) },
        )
}
