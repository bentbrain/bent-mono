from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
from release_lock import ReleaseLock  # noqa: E402

SHA = 'a' * 40
DEPLOYMENTS = 'repos/bentbrain/bent-mono/deployments'


class FakeGitHub:
    """Home deployments and their newest statuses, as GitHub's API returns them."""

    def __init__(self, existing=(), created=50, fail_on=None):
        self.created = created
        self.deployments = [{'id': id} for id, _ in existing]
        self.statuses = {id: ([] if state is None else [{'state': state}]) for id, state in existing}
        self.posts = []
        self.fail_on = fail_on

    def __call__(self, path, payload=None):
        if self.fail_on and self.fail_on in path:
            raise RuntimeError('GitHub unavailable')
        if payload is not None:
            self.posts.append((path, payload))
            if path == DEPLOYMENTS:
                self.deployments.insert(0, {'id': self.created})
                self.statuses[self.created] = []
                return {'id': self.created}
            id = int(path.split('/')[-2])
            self.statuses[id].insert(0, {'state': payload['state']})
            return {}
        if path.startswith(DEPLOYMENTS + '?'):
            assert 'environment=home-production' in path
            return sorted(self.deployments, key=lambda item: -item['id'])
        id = int(path.split('/')[-2])
        return self.statuses[id][:1]

    def states(self, id):
        return [payload['state'] for path, payload in self.posts if path == f'{DEPLOYMENTS}/{id}/statuses']


class ReleaseLockTests(unittest.TestCase):
    def test_a_release_holds_a_visible_deployment_until_it_ends(self):
        for succeeded, final in [(True, 'success'), (False, 'failure')]:
            api = FakeGitHub(existing=[(40, 'success'), (30, 'failure'), (20, 'inactive'), (10, 'error')])
            lock = ReleaseLock(SHA, api)
            lock.acquire()
            path, deployment = api.posts[0]
            self.assertEqual(path, DEPLOYMENTS)
            self.assertEqual(deployment['ref'], SHA)
            self.assertEqual(deployment['environment'], 'home-production')
            self.assertEqual(deployment['required_contexts'], [])
            self.assertFalse(deployment['auto_merge'])
            self.assertEqual(api.states(50), ['in_progress'])
            lock.release(succeeded)
            self.assertEqual(api.states(50), ['in_progress', final])
            lock.release(succeeded)
            self.assertEqual(api.states(50), ['in_progress', final])

    def test_an_older_active_release_stops_the_newer_one(self):
        # An older release may be queued, running or still starting, with no status yet.
        for state in ['in_progress', 'queued', 'pending', None]:
            api = FakeGitHub(existing=[(40, 'success'), (30, state)])
            with self.assertRaisesRegex(RuntimeError, 'Home release deployment 30 is still running'):
                ReleaseLock(SHA, api).acquire()
            self.assertEqual(api.states(50), ['error'])
            self.assertEqual(api.states(30), [])

    def test_a_newer_release_does_not_stop_the_older_one(self):
        # Two releases started together: the older one runs, the newer one stops.
        api = FakeGitHub(existing=[(60, None), (40, 'success')])
        lock = ReleaseLock(SHA, api)
        lock.acquire()
        self.assertEqual(api.states(50), ['in_progress'])

    def test_a_failed_check_never_leaves_the_new_deployment_active(self):
        api = FakeGitHub(existing=[(40, 'success')], fail_on='/40/statuses')
        with self.assertRaises(RuntimeError):
            ReleaseLock(SHA, api).acquire()
        self.assertEqual(api.states(50), ['error'])

    def test_malformed_replies_and_commits_are_refused(self):
        with self.assertRaises(RuntimeError):
            ReleaseLock('main', FakeGitHub())
        for reply in [{}, {'id': 0}, {'id': '50'}, {'id': True}, []]:
            with self.assertRaisesRegex(RuntimeError, 'malformed Home deployment'):
                ReleaseLock(SHA, lambda path, payload=None, reply=reply: reply).acquire()

    def test_a_failed_finish_leaves_instructions(self):
        api = FakeGitHub()
        lock = ReleaseLock(SHA, api)
        lock.acquire()
        api.fail_on = '/50/statuses'
        lock.release(True)
        self.assertIsNone(lock.id)


if __name__ == '__main__':
    unittest.main()
