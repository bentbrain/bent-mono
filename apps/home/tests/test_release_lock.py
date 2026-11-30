from pathlib import Path
import json
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
from release_lock import REF, ReleaseLock, clear  # noqa: E402

SHA = 'a' * 40
OTHER = 'b' * 40
PREVIOUS = 'c' * 40
REPO = 'repos/bentbrain/bent-mono'
LOCK = f'{REPO}/git/ref/release-locks/home'


class FakeGitHub:
    """The Git refs and commits API as GitHub answers it: a ref is created only when absent."""

    def __init__(self, login='operator'):
        self.login = login
        self.commits = {SHA: {'tree': 'e' * 40, 'parents': []}, OTHER: {'tree': 'd' * 40, 'parents': []}}
        self.ref = None
        self.calls = []
        self.fail = set()

    def client(self, login):
        def api(method, path, payload=None):
            return self(method, path, payload, login)
        return api

    def __call__(self, method, path, payload=None, login=None):
        self.calls.append((method, path))
        if (method, path) in self.fail:
            return 500, {'message': 'Server Error'}
        if (method, path) == ('GET', 'user'):
            return 200, {'login': login or self.login}
        if method == 'POST' and path == f'{REPO}/git/commits':
            sha = f'{len(self.commits):040x}'
            self.commits[sha] = {'tree': payload['tree'], 'parents': payload['parents'], 'message': payload['message'],
                                 'author': payload['author']}
            return 201, {'sha': sha}
        if method == 'GET' and path.startswith(f'{REPO}/git/commits/'):
            commit = self.commits.get(path.rsplit('/', 1)[1])
            if commit is None:
                return 404, {'message': 'Not Found'}
            return 200, {'tree': {'sha': commit['tree']}, 'message': commit.get('message', '')}
        if method == 'POST' and path == f'{REPO}/git/refs':
            assert payload['ref'] == REF
            if self.ref is not None:
                return 422, {'message': 'Reference already exists'}
            self.ref = payload['sha']
            return 201, {'ref': REF, 'object': {'sha': self.ref}}
        if method == 'GET' and path == LOCK:
            return (404, {'message': 'Not Found'}) if self.ref is None else (200, {'ref': REF, 'object': {'sha': self.ref}})
        if method == 'PATCH' and path == f'{REPO}/git/refs/release-locks/home':
            # Without force, only a fast-forward from the current ref is accepted.
            if self.ref is None or self.ref not in self.commits[payload['sha']]['parents']:
                return 422, {'message': 'Update is not a fast forward'}
            self.ref = payload['sha']
            return 200, {'ref': REF, 'object': {'sha': self.ref}}
        if method == 'DELETE' and path == f'{REPO}/git/refs/release-locks/home':
            if self.ref is None:
                return 422, {'message': 'Reference does not exist'}
            self.ref = None
            return 204, None
        raise AssertionError(f'Unexpected request {method} {path}')

    def record(self):
        return json.loads(self.commits[self.ref]['message'].partition('\n\n')[2])


def lock(github, sha=SHA, login='operator', run_id='run-1'):
    return ReleaseLock(sha, github.client(login), now=lambda: '2026-11-30T10:00:00Z', run_id=run_id)


class ReleaseLockTests(unittest.TestCase):
    def test_of_two_releases_only_one_holds_the_lock(self):
        github = FakeGitHub()
        first, second = lock(github, login='first', run_id='run-1'), lock(github, OTHER, login='second', run_id='run-2')
        first.acquire()
        with self.assertRaisesRegex(RuntimeError, 'Another Home release holds the lock .run run-1 by first'):
            second.acquire()
        self.assertEqual(github.record()['runId'], 'run-1')
        # The loser never deletes the winner's lock.
        second.release()
        self.assertIsNotNone(github.ref)
        first.release()
        self.assertIsNone(github.ref)
        second.acquire()
        self.assertEqual(github.record(), {'sha': OTHER, 'operator': 'second', 'startedAt': '2026-11-30T10:00:00Z',
                                           'runId': 'run-2', 'state': 'running'})

    def test_the_record_names_the_holder_without_a_private_address(self):
        github = FakeGitHub()
        lock(github).acquire()
        commit = github.commits[github.ref]
        self.assertEqual(commit['parents'], [SHA])
        self.assertEqual(commit['tree'], 'e' * 40)
        self.assertEqual(commit['author']['email'], 'operator@users.noreply.github.com')
        self.assertTrue(commit['message'].startswith('Home release lock\n\n'))

    def test_a_release_deletes_only_its_own_lock(self):
        github = FakeGitHub()
        mine = lock(github)
        mine.acquire()
        # An operator cleared the lock and another release took it.
        github.ref = None
        lock(github, OTHER, run_id='run-2').acquire()
        with self.assertRaisesRegex(RuntimeError, 'changed hands'):
            mine.release()
        self.assertEqual(github.record()['runId'], 'run-2')

    def test_the_public_state_is_recorded_on_the_holders_own_record(self):
        github = FakeGitHub()
        mine = lock(github)
        mine.acquire()
        mine.mark_public(PREVIOUS)
        self.assertEqual(github.record()['state'], 'public')
        self.assertEqual(github.record()['previous'], PREVIOUS)
        # A release that no longer holds the lock can't record over another holder.
        github.ref = None
        other = lock(github, OTHER, run_id='run-2')
        other.acquire()
        with self.assertRaisesRegex(RuntimeError, 'HTTP 422'):
            mine.mark_public(PREVIOUS)
        self.assertEqual(github.record()['state'], 'running')

    def test_a_release_that_changed_the_public_worker_blocks_the_next_one(self):
        github = FakeGitHub()
        stopped = lock(github)
        stopped.acquire()
        stopped.mark_public(PREVIOUS)
        with self.assertRaisesRegex(RuntimeError, 'stopped after changing the public Worker.*clear --run-id run-1'):
            lock(github, OTHER, run_id='run-2').acquire()

    def test_clearing_needs_the_operators_checks(self):
        github = FakeGitHub()
        stopped = lock(github)
        stopped.acquire()
        options = dict(processes_stopped=True, finished=False, rolled_back=False, public_revision=lambda: SHA, api=github)
        with self.assertRaisesRegex(RuntimeError, 'different release'):
            clear('run-9', **options)
        with self.assertRaisesRegex(RuntimeError, '--processes-stopped'):
            clear('run-1', **{**options, 'processes_stopped': False})
        # A release that stopped before the public Worker changed clears on the process check alone.
        self.assertIn('Cleared', clear('run-1', **options))
        self.assertIsNone(github.ref)
        self.assertEqual(clear('run-1', **options), 'No Home release holds the lock.')

        stopped = lock(github)
        stopped.acquire()
        stopped.mark_public(PREVIOUS)
        with self.assertRaisesRegex(RuntimeError, 'either --paired-release-finished or --public-rolled-back'):
            clear('run-1', **options)
        # The public Worker must match the operator's account of what happened.
        with self.assertRaisesRegex(RuntimeError, 'Finish the paired release first'):
            clear('run-1', **{**options, 'finished': True, 'public_revision': lambda: PREVIOUS})
        with self.assertRaisesRegex(RuntimeError, 'Roll the public Worker back first'):
            clear('run-1', **{**options, 'rolled_back': True, 'public_revision': lambda: SHA})
        self.assertIsNotNone(github.ref)
        self.assertIn('Cleared', clear('run-1', **{**options, 'rolled_back': True, 'public_revision': lambda: PREVIOUS}))
        self.assertIsNone(github.ref)

    def test_github_failures_and_foreign_refs_stop_the_release(self):
        github = FakeGitHub()
        github.fail.add(('POST', f'{REPO}/git/refs'))
        with self.assertRaisesRegex(RuntimeError, 'HTTP 500'):
            lock(github).acquire()
        github = FakeGitHub()
        github.ref = OTHER
        with self.assertRaisesRegex(RuntimeError, 'not a lock record'):
            lock(github).acquire()
        with self.assertRaises(RuntimeError):
            ReleaseLock('main', FakeGitHub())


if __name__ == '__main__':
    unittest.main()
