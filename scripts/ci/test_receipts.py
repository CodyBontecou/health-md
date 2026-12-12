import datetime as dt
from pathlib import Path
import tempfile
import unittest
from verify_junit import verify as verify_junit
from verify_run import budget_start, verify as verify_run


class RunBudgetTests(unittest.TestCase):
    def setUp(self):
        self.start = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
        self.now = self.start + dt.timedelta(seconds=119)
        self.receipts = [dict(lane=lane, status='passed', exit_code=0, source_sha='abc',
            working_tree_dirty=False, started_at=(self.start + dt.timedelta(seconds=15)).isoformat(),
            finished_at=(self.start + dt.timedelta(seconds=85)).isoformat(), elapsed_seconds=70)
            for lane in ('contracts', 'core', 'cli', 'practice', 'wake', 'consumer')]

    def test_complete_budget(self):
        self.assertEqual(verify_run(self.receipts, 'abc', self.start, self.now), 119)

    def test_setup_queue_and_reporting_count(self):
        with self.assertRaises(ValueError):
            verify_run(self.receipts, 'abc', self.start, self.start + dt.timedelta(seconds=121))

    def test_missing_duplicate_old_dirty_failed_and_slow_receipts_fail(self):
        for change in ({'lane': 'core'}, {'source_sha': 'old'}, {'working_tree_dirty': True},
                       {'status': 'running'}, {'exit_code': 1}, {'elapsed_seconds': 91},
                       {'finished_at': (self.start - dt.timedelta(seconds=1)).isoformat()}):
            with self.subTest(change=change), self.assertRaises(ValueError):
                receipts = [dict(r) for r in self.receipts]
                receipts[-1].update(change)
                verify_run(receipts, 'abc', self.start, self.now)
        with self.assertRaises(ValueError):
            verify_run(self.receipts[:5], 'abc', self.start, self.now)


class BudgetStartTests(unittest.TestCase):
    # Shaped like Android 3.5.9's run 48892569139: the release run was created at
    # 22:49:57, resolve finished and queued qualify at 22:50:33.
    workflow_run = {'created_at': '2026-12-11T22:49:57Z', 'run_started_at': '2026-12-11T22:49:57Z', 'run_attempt': 1}
    jobs = [{'name': 'Validate dispatch inputs and source', 'runner_name': 'r1', 'status': 'completed',
             'created_at': '2026-12-11T22:49:58Z'},
            {'name': 'F-Droid clean release build', 'runner_name': 'r2', 'status': 'in_progress',
             'created_at': '2026-12-11T22:50:33Z'},
            {'name': 'Qualify exact Android release SHA / test / CI', 'runner_name': 'r3',
             'status': 'in_progress', 'created_at': '2026-12-11T22:50:33Z'}]
    release = 'o/r/.github/workflows/android-play-release.yml@refs/heads/main'
    ci = 'o/r/.github/workflows/ci.yml@refs/pull/1/merge'

    def at(self, value):
        return dt.datetime.fromisoformat(value.replace('Z', '+00:00'))

    def test_direct_ci_counts_from_run_creation(self):
        self.assertEqual(budget_start(self.workflow_run, self.jobs, self.ci, 'r3'), self.at('2026-12-11T22:49:57Z'))

    def test_direct_ci_rerun_counts_from_the_new_attempt(self):
        rerun = dict(self.workflow_run, run_attempt=2, run_started_at='2026-12-11T23:30:00Z')
        self.assertEqual(budget_start(rerun, [], self.ci, 'r3'), self.at('2026-12-11T23:30:00Z'))

    def test_nested_ci_counts_from_its_own_job_queue_not_the_callers_earlier_jobs(self):
        self.assertEqual(budget_start(self.workflow_run, self.jobs, self.release, 'r3'), self.at('2026-12-11T22:50:33Z'))

    def test_nested_ci_without_an_identifiable_job_keeps_the_stricter_run_clock(self):
        strict = self.at('2026-12-11T22:49:57Z')
        self.assertEqual(budget_start(self.workflow_run, self.jobs, self.release, 'unknown'), strict)
        twins = self.jobs + [dict(self.jobs[2], name='other')]
        self.assertEqual(budget_start(self.workflow_run, twins, self.release, 'r3'), strict)
        self.assertEqual(budget_start(self.workflow_run, self.jobs, '', 'r3'), strict)

    def test_job_clock_never_starts_before_the_run(self):
        early = [dict(self.jobs[2], created_at='2026-12-11T22:00:00Z')]
        self.assertEqual(budget_start(self.workflow_run, early, self.release, 'r3'), self.at('2026-12-11T22:49:57Z'))


class JUnitInventoryTests(unittest.TestCase):
    def test_required_identity_and_failure_modes(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder) / 'test.xml'
            for body in ('', '<testcase classname="A" name="other"/>',
                         '<testcase classname="A" name="x"><skipped/></testcase>',
                         '<testcase classname="A" name="x"><failure/></testcase>',
                         '<testcase classname="A" name="x"/><testcase classname="A" name="x"/>'):
                p.write_text('<testsuite>' + body + '</testsuite>')
                with self.subTest(body=body), self.assertRaises(ValueError):
                    verify_junit([folder], ['A#x'])
            p.write_text('<testsuite><testcase classname="A" name="x"/></testsuite>')
            self.assertEqual(verify_junit([folder], ['A#x']), (1, []))

    def test_one_failed_attempt_then_a_pass_is_flaky_not_failed(self):
        with tempfile.TemporaryDirectory() as folder:
            p = Path(folder) / 'test.xml'
            failed = '<testcase classname="A" name="x"><failure/></testcase>'
            passed = '<testcase classname="A" name="x"/>'
            p.write_text('<testsuite>' + failed + passed + '</testsuite>')
            self.assertEqual(verify_junit([folder], ['A#x']), (1, ['A#x']))
            for body in (passed + failed, failed + failed + passed, failed + failed):
                p.write_text('<testsuite>' + body + '</testsuite>')
                with self.subTest(body=body), self.assertRaises(ValueError):
                    verify_junit([folder], ['A#x'])
