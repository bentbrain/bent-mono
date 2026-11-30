"""Let one paired Home release run at a time, across operators and machines.

The lock is the Git ref refs/release-locks/home in the GitHub repository.
GitHub creates a ref only when it doesn't exist yet, so of two releases that
start together exactly one gets it. Only accounts that can push to the
repository can create or delete it. The ref points to a commit whose message
records the holder: the release commit, the GitHub account, the start time,
a run ID and the release's state.

A release starts in the `running` state. Just before it changes the public
Worker it records `public`, with the revision production reported before the
release. A release that stops in `running` releases the lock. A release that
stops in `public` keeps it, because the public Worker may no longer match
the private card, and the next release refuses to start until an operator
clears it with this script's `clear` command.

Usage, from apps/home:
  python3 scripts/release_lock.py status
  python3 scripts/release_lock.py clear --run-id <id> --processes-stopped
      [--paired-release-finished | --public-rolled-back]
"""
import argparse
from datetime import datetime, timezone
import json
import re
import subprocess
import sys
import uuid

REPOSITORY = 'bentbrain/bent-mono'
REF = 'refs/release-locks/home'
SHA = re.compile(r'[a-f0-9]{40}')
TITLE = 'Home release lock'
STATES = {'running', 'public'}


def github(method, path, payload=None):
    """GitHub's HTTP status and JSON reply for one API request, through the authenticated gh CLI."""
    args = ['gh', 'api', '--include', '--method', method, path]
    if payload is not None:
        args += ['--input', '-']
    result = subprocess.run(
        args, input=None if payload is None else json.dumps(payload),
        capture_output=True, text=True, timeout=60,
    )
    head, _, body = result.stdout.replace('\r\n', '\n').partition('\n\n')
    match = re.match(r'HTTP/[\d.]+ (\d{3})', head)
    if not match:
        raise RuntimeError(f'GitHub request for the Home release lock failed (gh exit {result.returncode})')
    try:
        reply = json.loads(body) if body.strip() else None
    except json.JSONDecodeError:
        reply = None
    return int(match.group(1)), reply


def _expect(reply, status, *, label):
    code, body = reply
    if code != status:
        raise RuntimeError(f'GitHub answered HTTP {code} for {label}')
    return body


def _sha(value, label):
    if not isinstance(value, str) or not SHA.fullmatch(value):
        raise RuntimeError(f'GitHub returned a malformed {label}')
    return value


def describe(holder):
    state = ('updated the public Worker, private card not confirmed' if holder['state'] == 'public'
             else 'running')
    return (f"run {holder['runId']} by {holder['operator']}, started {holder['startedAt']} "
            f"for commit {holder['sha'][:12]} ({state})")


class ReleaseLock:
    def __init__(self, sha, api=github, now=None, run_id=None):
        if not isinstance(sha, str) or not SHA.fullmatch(sha):
            raise RuntimeError('Home release lock requires an exact source commit')
        self.sha = sha
        self.api = api
        self.now = now or (lambda: datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ'))
        self.run_id = run_id or uuid.uuid4().hex
        self.commit = None
        self.payload = None

    def holder(self):
        """The current holder's record and lock commit, or None when no release holds the lock."""
        code, body = self.api('GET', f'repos/{REPOSITORY}/git/ref/release-locks/home')
        if code == 404:
            return None
        if code != 200 or not isinstance(body, dict) or body.get('ref') != REF:
            raise RuntimeError(f'GitHub answered HTTP {code} for the Home release lock')
        commit = _sha((body.get('object') or {}).get('sha'), 'Home release lock')
        message = _expect(self.api('GET', f'repos/{REPOSITORY}/git/commits/{commit}'), 200,
                          label='the Home release lock record')
        record = None
        if isinstance(message, dict) and isinstance(message.get('message'), str):
            title, _, text = message['message'].partition('\n\n')
            if title == TITLE:
                try:
                    record = json.loads(text)
                except json.JSONDecodeError:
                    record = None
        if (not isinstance(record, dict) or record.get('state') not in STATES
                or not all(isinstance(record.get(key), str) for key in ['sha', 'operator', 'startedAt', 'runId'])):
            raise RuntimeError(
                f'The Home release lock points to {commit[:12]}, which is not a lock record. Check it with '
                f'`gh api repos/{REPOSITORY}/git/ref/release-locks/home`.'
            )
        return {**record, 'commit': commit}

    def acquire(self):
        user = _expect(self.api('GET', 'user'), 200, label='the GitHub account')
        operator = user.get('login') if isinstance(user, dict) else None
        if not isinstance(operator, str) or not re.fullmatch(r'[A-Za-z0-9-]+', operator):
            raise RuntimeError('GitHub returned a malformed account')
        self.payload = {'sha': self.sha, 'operator': operator, 'startedAt': self.now(),
                        'runId': self.run_id, 'state': 'running'}
        commit = self._record(self.payload, self.sha)
        code, _ = self.api('POST', f'repos/{REPOSITORY}/git/refs', {'ref': REF, 'sha': commit})
        if code == 201:
            self.commit = commit
            return
        holder = self.holder() if code == 422 else None
        if holder is None:
            raise RuntimeError(f'GitHub answered HTTP {code} when creating the Home release lock')
        if holder['state'] == 'public':
            raise RuntimeError(
                f'An earlier Home release ({describe(holder)}) stopped after changing the public Worker. '
                'Make sure its processes have stopped, finish that paired release or roll the public Worker '
                f"back to {holder.get('previous', 'its earlier revision')}, then run "
                f"`python3 scripts/release_lock.py clear --run-id {holder['runId']} --processes-stopped "
                '--paired-release-finished` or `... --public-rolled-back`.'
            )
        raise RuntimeError(
            f'Another Home release holds the lock ({describe(holder)}). Wait for it to finish. '
            'If it stopped without finishing, make sure its processes have stopped, then run '
            f"`python3 scripts/release_lock.py clear --run-id {holder['runId']} --processes-stopped`."
        )

    def mark_public(self, previous):
        """Record, before the public Worker changes, that the private card is no longer confirmed."""
        if self.commit is None:
            raise RuntimeError('The Home release lock is not held')
        payload = {**self.payload, 'state': 'public', 'previous': _sha(previous, 'production revision')}
        commit = self._record(payload, self.commit)
        # Without force, GitHub moves the ref only from an ancestor, so only from this release's record.
        code, _ = self.api('PATCH', f'repos/{REPOSITORY}/git/refs/release-locks/home', {'sha': commit, 'force': False})
        if code != 200:
            raise RuntimeError(f'GitHub answered HTTP {code} when updating the Home release lock')
        self.commit = commit
        self.payload = payload

    def release(self):
        """Delete the lock when this release still holds it."""
        if self.commit is None:
            return
        _delete(self.api, self.commit)
        self.commit = None

    def _record(self, payload, parent):
        release = _expect(self.api('GET', f'repos/{REPOSITORY}/git/commits/{self.sha}'), 200,
                          label='the release commit')
        tree = _sha((release.get('tree') or {}).get('sha') if isinstance(release, dict) else None, 'release tree')
        # The account's public noreply address, so the record holds no private email address.
        identity = {'name': payload['operator'], 'email': f"{payload['operator']}@users.noreply.github.com",
                    'date': self.now()}
        body = _expect(self.api('POST', f'repos/{REPOSITORY}/git/commits', {
            'message': f'{TITLE}\n\n{json.dumps(payload, sort_keys=True)}',
            'tree': tree, 'parents': [parent], 'author': identity, 'committer': identity,
        }), 201, label='the Home release lock record')
        return _sha(body.get('sha') if isinstance(body, dict) else None, 'Home release lock record')


def _delete(api, commit):
    # GitHub has no conditional delete for refs. The lock is read again just
    # before deleting it, and no other release can create it while it exists.
    code, body = api('GET', f'repos/{REPOSITORY}/git/ref/release-locks/home')
    if code != 200 or (body or {}).get('object', {}).get('sha') != commit:
        raise RuntimeError('The Home release lock changed hands; it was left in place')
    code, _ = api('DELETE', f'repos/{REPOSITORY}/git/refs/release-locks/home')
    if code != 204:
        raise RuntimeError(f'GitHub answered HTTP {code} when deleting the Home release lock')


def clear(run_id, *, processes_stopped, finished, rolled_back, public_revision, api=github):
    """Delete a lock a stopped release left behind, after the operator's checks."""
    holder = ReleaseLock('0' * 40, api).holder()
    if holder is None:
        return 'No Home release holds the lock.'
    if holder['runId'] != run_id:
        raise RuntimeError(f'The lock belongs to a different release: {describe(holder)}')
    if not processes_stopped:
        raise RuntimeError('Confirm with --processes-stopped that the release\'s local and remote processes have stopped')
    if holder['state'] == 'public':
        if finished == rolled_back:
            raise RuntimeError('Pass either --paired-release-finished or --public-rolled-back')
        expected = holder['sha'] if finished else holder.get('previous')
        current = public_revision()
        if current != expected:
            raise RuntimeError(
                f'The public Worker reports {current}, not {expected}. '
                + ('Finish the paired release first.' if finished else 'Roll the public Worker back first.')
            )
    _delete(api, holder['commit'])
    return f'Cleared the Home release lock of {describe(holder)}.'


def _public_revision():
    response = subprocess.check_output(
        ['curl', '--fail', '--silent', '--show-error', '--retry', '3', 'https://home.bent.build/api/release'],
        text=True,
    )
    return json.loads(response).get('sourceRevision')


def main(argv=None):
    parser = argparse.ArgumentParser(description='Show or clear the Home paired release lock.')
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('status')
    clearing = commands.add_parser('clear')
    clearing.add_argument('--run-id', required=True)
    clearing.add_argument('--processes-stopped', action='store_true')
    clearing.add_argument('--paired-release-finished', action='store_true')
    clearing.add_argument('--public-rolled-back', action='store_true')
    args = parser.parse_args(argv)
    if args.command == 'status':
        holder = ReleaseLock('0' * 40).holder()
        print('No Home release holds the lock.' if holder is None else f'Held by {describe(holder)}.')
        return
    print(clear(args.run_id, processes_stopped=args.processes_stopped, finished=args.paired_release_finished,
                rolled_back=args.public_rolled_back, public_revision=_public_revision))


if __name__ == '__main__':
    try:
        main()
    except RuntimeError as error:
        print(error, file=sys.stderr)
        sys.exit(1)
