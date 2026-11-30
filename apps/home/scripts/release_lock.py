"""Let one paired Home release run at a time, across operators and machines.

Each release creates a GitHub deployment to the home-production environment
and keeps it in progress until the release ends. A release proceeds only
when no older Home deployment is still active, so the oldest of two
concurrent releases runs and the other stops before it changes anything.
The deployment is visible on the repository's Deployments page and records
who started the release and from which commit.
"""
import json
import re
import subprocess
import sys

REPOSITORY = 'bentbrain/bent-mono'
ENVIRONMENT = 'home-production'
# A deployment with no status yet was just created by a release that is still starting.
ACTIVE = {'queued', 'pending', 'in_progress'}
SHA = re.compile(r'[a-f0-9]{40}')


def github(path, payload=None):
    """A GitHub API reply through the authenticated gh CLI."""
    args = ['gh', 'api', path]
    if payload is not None:
        args += ['--method', 'POST', '--input', '-']
    output = subprocess.check_output(
        args, input=None if payload is None else json.dumps(payload), text=True, timeout=60,
    )
    return json.loads(output)


def _id(value):
    if not isinstance(value, int) or isinstance(value, bool) or value <= 0:
        raise RuntimeError('GitHub returned a malformed Home deployment')
    return value


class ReleaseLock:
    def __init__(self, sha, api=github):
        if not SHA.fullmatch(sha):
            raise RuntimeError('Home release lock requires an exact source commit')
        self.sha = sha
        self.api = api
        self.id = None

    def acquire(self):
        deployment = self.api(f'repos/{REPOSITORY}/deployments', {
            'ref': self.sha,
            'environment': ENVIRONMENT,
            'description': 'Home paired release',
            'auto_merge': False,
            'required_contexts': [],
            'production_environment': True,
        })
        self.id = _id(deployment.get('id') if isinstance(deployment, dict) else None)
        try:
            holder = self._older_active_release()
        except BaseException:
            self._status('error', 'Stopped: could not check other Home releases')
            raise
        if holder is not None:
            self._status('error', 'Stopped: another Home release was running')
            raise RuntimeError(
                f'Home release deployment {holder} is still running. Wait for it to finish. '
                'If it stopped without finishing, check the public Worker and private card, then mark it with '
                f'`gh api repos/{REPOSITORY}/deployments/{holder}/statuses -f state=error` and start again.'
            )
        self._status('in_progress', 'Home paired release running')

    def release(self, succeeded):
        if self.id is None:
            return
        try:
            if succeeded:
                self._status('success', 'Home paired release finished', environment_url='https://home.bent.build')
            else:
                self._status('failure', 'Home paired release stopped')
        except Exception:
            # The deployment stays active and keeps holding the lock, which the next release reports.
            print(
                f'Could not mark Home release deployment {self.id} as finished; mark it with '
                f'`gh api repos/{REPOSITORY}/deployments/{self.id}/statuses -f state='
                f'{"success" if succeeded else "failure"}`.',
                file=sys.stderr,
            )
        self.id = None

    def _older_active_release(self):
        for page in range(1, 11):
            deployments = self.api(
                f'repos/{REPOSITORY}/deployments?environment={ENVIRONMENT}&per_page=100&page={page}'
            )
            if not isinstance(deployments, list):
                raise RuntimeError('GitHub returned a malformed Home deployment list')
            # GitHub lists the newest first, so the oldest active release is the last one found.
            holder = None
            for deployment in deployments:
                other = _id(deployment.get('id') if isinstance(deployment, dict) else None)
                if other < self.id and self._active(other):
                    holder = other
            if holder is not None or len(deployments) < 100:
                return holder
        raise RuntimeError('Too many Home deployments to check')

    def _active(self, deployment):
        statuses = self.api(f'repos/{REPOSITORY}/deployments/{deployment}/statuses?per_page=1')
        if not isinstance(statuses, list):
            raise RuntimeError('GitHub returned a malformed Home deployment status list')
        return not statuses or statuses[0].get('state') in ACTIVE

    def _status(self, state, description, **extra):
        self.api(f'repos/{REPOSITORY}/deployments/{self.id}/statuses', {
            'state': state, 'description': description, **extra,
        })
