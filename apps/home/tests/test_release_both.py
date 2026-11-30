import importlib.util
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
from contextlib import ExitStack, contextmanager
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).parents[1] / 'scripts'))
spec = importlib.util.spec_from_file_location('release_both', Path(__file__).parents[1] / 'scripts/release_both.py')
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
SHA = 'a' * 40
PREVIOUS = 'c' * 40


@contextmanager
def operator(preflight=None):
    with ExitStack() as stack:
        stack.enter_context(patch.object(module, 'load_config', return_value=SimpleNamespace(checkout=Path('/synthetic-ha'))))
        transport = stack.enter_context(patch.object(module, 'HATransport'))
        transport.return_value.preflight.side_effect = preflight
        transport.lock = stack.enter_context(patch.object(module, 'ReleaseLock'))
        yield transport


class PairedReleaseTests(unittest.TestCase):
    def test_source_requires_an_exact_clean_checkout(self):
        for output in [['short'], [SHA, ' M changed-file']]:
            with patch.object(module.subprocess, 'check_output', side_effect=output):
                with self.assertRaises(RuntimeError):
                    module.source_revision()
        with patch.object(module.subprocess, 'check_output', side_effect=[SHA + '\n', '']):
            self.assertEqual(module.source_revision(), SHA)

    def test_public_readiness_requires_exact_revision_and_existing_schema(self):
        for documents in [
            [{'sourceRevision': 'b' * 40}],
            [{'sourceRevision': SHA, 'extra': True}],
            [{'sourceRevision': SHA}, {'schema': 2}],
        ]:
            with patch.object(module, 'public_json', side_effect=documents):
                with self.assertRaises(RuntimeError):
                    module.verify_public_release(SHA)
        with patch.object(module, 'public_json', side_effect=[{'sourceRevision': SHA}, {'schema': 1}]):
            module.verify_public_release(SHA)

    def test_gate_pins_source_and_calls_root_checker(self):
        with patch.object(module, 'source_revision', return_value='b' * 40), patch.object(module, 'run') as run:
            with self.assertRaises(RuntimeError):
                module.require_release_checks(SHA, PREVIOUS)
            run.assert_not_called()
        with patch.object(module, 'source_revision', return_value=SHA), patch.object(module, 'run') as run:
            module.require_release_checks(SHA, PREVIOUS)
            run.assert_called_once_with('node', str(module.root.parents[1] / 'scripts/require-release-checks.mjs'), '--sha', SHA, '--previous', PREVIOUS)

    def test_previous_release_is_the_revision_production_reports(self):
        with patch.object(module, 'public_json', return_value={'sourceRevision': PREVIOUS}) as public:
            self.assertEqual(module.production_revision(), PREVIOUS)
            public.assert_called_once_with('/api/release')
        for document in [{}, {'sourceRevision': None}, {'sourceRevision': 'main'}, {'sourceRevision': PREVIOUS[:12]}, [PREVIOUS]]:
            with patch.object(module, 'public_json', return_value=document):
                with self.assertRaises(RuntimeError):
                    module.production_revision()

    def test_failed_public_readiness_or_second_gate_never_advances_private_card(self):
        for ready_error, gate_errors in [(RuntimeError('stale public revision'), [None]), (None, [None, RuntimeError('new main')])]:
            with operator() as transport, patch.object(module, 'source_revision', return_value=SHA), patch.object(module, 'production_revision', return_value=PREVIOUS), patch.object(module, 'run') as run, patch.object(module, 'require_release_checks', side_effect=gate_errors), patch.object(module, 'verify_public_release', side_effect=ready_error):
                with self.assertRaises(RuntimeError):
                    module.main()
                # The lock is released as a failure, so the next release can start.
                transport.lock.return_value.release.assert_called_once_with(False)
                self.assertFalse(any('scripts/prepare_ha_release.py' in item.args for item in run.call_args_list))
                self.assertFalse(any('scripts/deploy_ha_release.py' in item.args for item in run.call_args_list))

    def test_unreachable_private_route_leaves_public_and_private_mutations_unstarted(self):
        with operator(RuntimeError('Synthetic HA unavailable')) as transport, patch.object(module, 'source_revision', return_value=SHA), patch.object(module, 'production_revision') as production, patch.object(module, 'run') as run, patch.object(module, 'require_release_checks') as gate:
            with self.assertRaises(RuntimeError):
                module.main()
            transport.return_value.preflight.assert_called_once()
            transport.lock.assert_not_called()
            production.assert_not_called()
            gate.assert_not_called()
            for mutation in ['deploy:public', 'scripts/prepare_ha_release.py', 'scripts/deploy_ha_release.py', 'scripts/verify_ha_release.py']:
                self.assertFalse(any(mutation in item.args for item in run.call_args_list))

    def test_paired_release_orders_public_readiness_and_gate_before_private_mutation(self):
        events = []

        class Lock:
            def __init__(self, sha):
                events.append(('lock', sha))

            def acquire(self):
                events.append(('acquire',))

            def release(self, succeeded):
                events.append(('release', succeeded))

        with tempfile.TemporaryDirectory() as directory, operator(), patch.object(module, 'ReleaseLock', Lock), patch.object(module, 'root', Path(directory)), patch.object(module, 'source_revision', return_value=SHA), patch.object(module, 'production_revision', side_effect=lambda: events.append(('production',)) or PREVIOUS), patch.object(module, 'run', side_effect=lambda *args, **kwargs: events.append(('run', args, kwargs))), patch.object(module, 'require_release_checks', side_effect=lambda sha, previous: events.append(('gate', sha, previous))), patch.object(module, 'verify_public_release', side_effect=lambda sha: events.append(('ready', sha))):
            module.main()
        deploy = next(index for index, event in enumerate(events) if event[:2] == ('run', ('bun', 'run', 'deploy:public')))
        prepare = next(index for index, event in enumerate(events) if event[:2] == ('run', ('python3', 'scripts/prepare_ha_release.py', '/synthetic-ha')))
        switch = next(index for index, event in enumerate(events) if event[:2] == ('run', ('python3', 'scripts/deploy_ha_release.py')))
        # The lock is held from before production's revision is read until the release ends.
        self.assertEqual(events[deploy - 4:deploy - 1], [('lock', SHA), ('acquire',), ('production',)])
        self.assertEqual(events[-1], ('release', True))
        self.assertEqual(events.count(('production',)), 1)
        self.assertEqual(events[deploy - 1], ('gate', SHA, PREVIOUS))
        self.assertEqual(events[deploy + 1], ('ready', SHA))
        self.assertEqual(events[prepare - 1], ('gate', SHA, PREVIOUS))
        # The public revision is checked again immediately before the private card switches.
        self.assertEqual(events[switch - 1], ('ready', SHA))
        self.assertEqual(events[deploy][2]['env']['HOME_RELEASE_SHA'], SHA)

    def test_a_held_lock_stops_the_release_before_production_is_read(self):
        with operator() as transport, patch.object(module, 'source_revision', return_value=SHA), patch.object(module, 'production_revision') as production, patch.object(module, 'run') as run, patch.object(module, 'require_release_checks') as gate:
            transport.lock.return_value.acquire.side_effect = RuntimeError('Home release deployment 7 is still running.')
            with self.assertRaises(RuntimeError):
                module.main()
            production.assert_not_called()
            gate.assert_not_called()
            transport.lock.return_value.release.assert_not_called()
            for mutation in ['deploy:public', 'scripts/prepare_ha_release.py', 'scripts/deploy_ha_release.py']:
                self.assertFalse(any(mutation in item.args for item in run.call_args_list))

if __name__ == '__main__':
    unittest.main()
