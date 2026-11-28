package com.healthmd.presentation.schedule

import com.healthmd.presentation.common.ConfigurationProtectionUi
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.advanceUntilIdle
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ProfileAutosaveTest {
    @Test
    fun `locking during the debounce discards the pending edit and reports the lock`() = runTest {
        val draft = ProfileAutosave("saved").apply { value = "pending" }
        val writes = mutableListOf<String>()
        var locked = false
        var blockedChanges = 0
        launch {
            draft.saveAfterEditingSettles(
                draft.value,
                { ConfigurationProtectionUi(locked) { blockedChanges++ } },
                { true },
                writes::add,
            )
        }
        runCurrent()
        assertTrue(writes.isEmpty())
        locked = true
        advanceUntilIdle()

        assertEquals(emptyList<String>(), writes)
        assertEquals("saved", draft.value)
        assertFalse(draft.isDirty)
        assertEquals(1, blockedChanges)
    }

    @Test
    fun `validation changes during the debounce leave the invalid draft unsaved`() = runTest {
        val draft = ProfileAutosave("saved").apply { value = "pending" }
        val writes = mutableListOf<String>()
        var valid = true
        launch {
            draft.saveAfterEditingSettles(draft.value, { ConfigurationProtectionUi() }, { valid }, writes::add)
        }
        runCurrent()
        valid = false
        advanceUntilIdle()

        assertEquals(emptyList<String>(), writes)
        assertEquals("pending", draft.value)
        assertTrue(draft.isDirty)
    }

    @Test
    fun `only the latest draft is written when the earlier debounce resumes`() = runTest {
        val draft = ProfileAutosave("saved").apply { value = "pending" }
        val writes = mutableListOf<String>()
        launch {
            draft.saveAfterEditingSettles(draft.value, { ConfigurationProtectionUi() }, { true }, writes::add)
        }
        runCurrent()
        draft.value = "newer"
        draft.saveAfterEditingSettles(draft.value, { ConfigurationProtectionUi() }, { true }, writes::add)

        assertEquals(listOf("newer"), writes)
        assertEquals("newer", draft.saved)
        assertFalse(draft.isDirty)
    }
}
