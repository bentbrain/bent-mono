import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createRoot } from 'react-dom/client';
import { CSPProvider } from '@base-ui/react/csp-provider';
import { ArrowLeft, ArrowUpRight, MessageCircle, Target, X, MapPin } from 'lucide-react';
import { z } from 'zod';
import { toast } from 'sonner';
import {
  contextSchema,
  defaultTheme,
  projectSchema,
  publicJobSchema,
  publicUserSchema,
  themeSchema,
  threadSchema,
} from '../shared/models.js';
import type { Theme, Thread } from '../shared/models.js';
import { createConnectionStore } from './connection-store.js';
import { latestRuns, pollWhileVisible, type Poller } from './polling.js';
import { newestJob, newestThread, requestWork, useMutationState } from './mutations.js';
import { ApiError, applyTheme, messageOf, request, rootElement } from './ui.js';
import { Button } from './components/ui/button.js';
import { Badge } from './components/ui/badge.js';
import { TooltipProvider } from './components/ui/tooltip.js';
import { Toaster } from './components/ui/sonner.js';
import { Empty, IconAction } from './components/common.js';
import { Conversation } from './components/conversation.js';
import { FeedbackComposer } from './components/feedback-composer.js';
import { PageThreads } from './components/page-threads.js';
import type { Work } from './agent-status.js';
import { createDrafts } from './drafts.js';
import { ConnectionError, deviceConnectionSchema, exchangeConnection } from '../shared/oauth.js';
import { boundedMessage, maxPins } from './pin-protocol.js';

const parameters = new URLSearchParams(location.search);
const projectId = parameters.get('project') ?? '';
const parentOrigin = parameters.get('origin') ?? '';
const connectRequested = parameters.get('connect') === '1';
const embedHeaders = { 'x-feedback-project': projectId, 'x-feedback-origin': parentOrigin };
const send = (data: unknown) => {
  parent.postMessage(data, parentOrigin);
};
function applyToolbarTheme(theme: Theme) {
  applyTheme(theme);
  const rendered = {
    ...theme,
    mode: document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light',
    accent: document.documentElement.style.getPropertyValue('--primary').trim(),
  };
  send({ type: 'feedback:theme', theme: rendered, ...rendered });
}
const publicProjectSchema = z.object({ name: z.string(), theme: themeSchema });
const themeOverridesSchema = z
  .object({
    mode: themeSchema.shape.mode.unwrap().optional(),
    accent: themeSchema.shape.accent.unwrap().optional(),
    radius: themeSchema.shape.radius.unwrap().optional(),
    density: themeSchema.shape.density.unwrap().optional(),
    placement: themeSchema.shape.placement.unwrap().optional(),
  })
  .strict();
const connectionStore = createConnectionStore(
  `feedback-embed:${projectId}:${parentOrigin}`,
  location.origin,
);
// Background tabs don't poll. Idle visible tabs poll slowly and catch up as
// soon as the page returns or the frame regains focus.
const activePollMs = 5_000;
const idleRefreshPollMs = 30_000;
const idleSessionPollMs = 60_000;

function Toolbar() {
  const [expanded, setExpanded] = useState(false);
  const [configured, setConfigured] = useState(false);
  const [mini, setMini] = useState(false);
  const [showPins, setShowPins] = useState(false);
  const [connection, setAuth] = useState(connectionStore.read);
  const [sessionUser, setSessionUser] = useState<z.infer<typeof publicUserSchema> | null>(null);
  const [verified, setVerified] = useState(false);
  const [verifiedUserId, setVerifiedUserId] = useState<string | null>(null);
  const [connecting, setConnecting] = useState(connectRequested);
  const [cookieStatus, setCookieStatus] = useState<
    'checking' | 'available' | 'unavailable' | 'blocked'
  >('checking');
  const auth = useMemo(
    () =>
      sessionUser && cookieStatus === 'available'
        ? { user: sessionUser }
        : cookieStatus === 'unavailable'
          ? connection
          : null,
    [sessionUser, connection, cookieStatus],
  );
  const [projectName, setProjectName] = useState('Feedback');
  const [theme, setTheme] = useState<Theme>(defaultTheme);
  const [systemMode, setSystemMode] = useState<'light' | 'dark' | null>(null);
  const [overrides, setOverrides] = useState<z.infer<typeof themeOverridesSchema>>({});
  const [page, setPage] = useState('');
  const [matchedAnchors, setMatchedAnchors] = useState<{ url: string; threadIds: string[] }>({
    url: '',
    threadIds: [],
  });
  const [screen, setScreen] = useState<'list' | 'selecting' | 'compose' | 'thread'>('list');
  const [context, setContext] = useState<z.infer<typeof contextSchema> | null>(null);
  const [threads, setThreads, cachedThreads] = useMutationState<Thread[]>([]);
  const [activeDetail, setActiveDetail, cachedDetail] = useMutationState<Thread | null>(null);
  const [nextBefore, setNextBefore] = useState<number | null>(null);
  const loadedPages = useRef(false);
  const [jobs, setJobs, cachedJobs] = useMutationState<Work[]>([]);
  const [role, setRole] = useState('viewer');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [selectionUnavailable, setSelectionUnavailable] = useState(false);
  const selecting = Boolean(auth && expanded && screen === 'selecting');
  const [draft, setDraft] = useState('');
  const [replyDrafts] = useState(createDrafts);
  const [posting, setPosting] = useState<'post' | 'send' | null>(null);
  const [pending, setPending] = useState<{
    id: string;
    clientId: string;
    code: string;
    interval: number;
    url: string;
    expires: number;
  } | null>(null);
  const version = useRef(0);
  // Poll quickly while someone uses the toolbar or an agent is working.
  const isEngaged = expanded || connecting || Boolean(pending);
  const isWorking = jobs.some((job) => job.status === 'queued' || job.status === 'running');
  const engaged = useRef(isEngaged);
  engaged.current = isEngaged;
  const working = useRef(isWorking);
  working.current = isWorking;
  const sessionPoller = useRef<Poller | null>(null);
  // Set from the start of sign-out until revocation finishes. Sign-out hides
  // project content at once, refreshes stop updating it, and a refresh failure
  // can't clear the stored grant before sign-out revokes it.
  const signingOut = useRef(false);
  const refreshPoller = useRef<Poller | null>(null);
  const active =
    activeDetail?.id === activeId ? activeDetail : threads.find((thread) => thread.id === activeId);
  const resolvedTheme = useMemo(
    () => themeSchema.parse({ ...theme, ...overrides }),
    [theme, overrides],
  );
  const appliedTheme = useMemo(
    () =>
      resolvedTheme.mode === 'system' && systemMode
        ? { ...resolvedTheme, mode: systemMode }
        : resolvedTheme,
    [resolvedTheme, systemMode],
  );
  const latestAuth = useRef(connection);
  const latestSession = useRef(sessionUser);
  latestSession.current = sessionUser;
  const api = useCallback(
    async (path: string, options: { method?: string; body?: unknown } = {}) => {
      if (latestSession.current) return request(path, { ...options, headers: embedHeaders });
      const current = await connectionStore.current();
      if (current.token !== latestAuth.current?.token) {
        latestAuth.current = current;
        setAuth(current);
      }
      return request(path, { ...options, token: current.token });
    },
    [],
  );
  // Whoever signs in next must not see text the last person was writing.
  const lastUser = useRef<string | null>(null);
  const forgetDrafts = useEffectEvent(() => {
    replyDrafts.clear();
    back();
  });
  const refresh = useCallback(async () => {
    if (!auth || signingOut.current) return;
    const current = ++version.current;
    const query = new URLSearchParams({ status: 'open', origin: parentOrigin });
    const [list, projects, currentThread] = await Promise.all([
      api(`/api/projects/${projectId}/threads?${query.toString()}`),
      api('/api/projects'),
      activeId ? api(`/api/threads/${activeId}`) : Promise.resolve(null),
    ]);
    if (current !== version.current) return;
    const data = z
      .object({
        threads: z.array(threadSchema),
        jobs: z.array(publicJobSchema),
        nextBefore: z.number().nullable(),
      })
      .parse(list);
    const latest = currentThread
      ? z.object({ thread: threadSchema, jobs: z.array(publicJobSchema) }).parse(currentThread)
      : null;
    if (latest) {
      data.threads = data.threads.map((thread) =>
        thread.id === latest.thread.id ? latest.thread : thread,
      );
      data.jobs = [...data.jobs.filter((job) => job.threadId !== latest.thread.id), ...latest.jobs];
    }
    const ids = cachedThreads.current
      .filter(
        (thread) =>
          new URL(thread.context.url).origin === parentOrigin &&
          !data.threads.some((fresh) => fresh.id === thread.id),
      )
      .map((thread) => thread.id);
    const batches = Array.from({ length: Math.ceil(ids.length / 50) }, (_, index) =>
      ids.slice(index * 50, index * 50 + 50),
    );
    const retained = await Promise.all(
      batches.map(async (batch) => {
        const criteria = new URLSearchParams(query);
        criteria.set('ids', batch.join(','));
        return z
          .object({ threads: z.array(threadSchema) })
          .parse(await api(`/api/projects/${projectId}/threads?${criteria.toString()}`)).threads;
      }),
    );
    if (current !== version.current) return;
    if (latest) setActiveDetail(latest.thread);
    setThreads([...data.threads, ...retained.flat()]);
    if (!loadedPages.current) setNextBefore(data.nextBefore);
    setJobs(data.jobs);
    const own = z
      .object({ projects: z.array(projectSchema.extend({ role: z.string() })) })
      .parse(projects)
      .projects.find((item) => item.id === projectId);
    setRole(own?.role ?? 'viewer');
    setVerified(Boolean(own));
    setVerifiedUserId(own ? (auth.user?.id ?? null) : null);
    if (own) {
      setTheme(own.theme);
      setConnecting(false);
    }
  }, [auth, api, activeId, cachedThreads, setActiveDetail, setJobs, setThreads]);
  useEffect(() => {
    let cancelled = false;
    let checking = false;
    // A check requested mid-flight runs again afterwards while the page is
    // visible, so a session that appears during a request is still seen.
    let again = false;
    const check = async () => {
      if (checking) {
        again = true;
        return;
      }
      checking = true;
      try {
        const response = z
          .object({ user: publicUserSchema, kind: z.literal('embed') })
          .parse(await request('/api/me', { headers: embedHeaders }));
        if (!cancelled) {
          if (lastUser.current && lastUser.current !== response.user.id) forgetDrafts();
          lastUser.current = response.user.id;
          setCookieStatus('available');
          setSessionUser((previous) =>
            previous?.id === response.user.id && previous.name === response.user.name
              ? previous
              : response.user,
          );
        }
      } catch (failure) {
        if (!cancelled) {
          const signedOut = failure instanceof ApiError && failure.status === 401;
          if (signedOut && lastUser.current) {
            forgetDrafts();
            lastUser.current = null;
          }
          setSessionUser(null);
          setCookieStatus(signedOut ? 'unavailable' : 'blocked');
        }
      } finally {
        checking = false;
        const retry = again && !cancelled && document.visibilityState !== 'hidden';
        again = false;
        if (retry) void check();
      }
    };
    const poller = pollWhileVisible(
      () => void check(),
      () => (engaged.current ? activePollMs : idleSessionPollMs),
    );
    sessionPoller.current = poller;
    return () => {
      cancelled = true;
      poller.stop();
      sessionPoller.current = null;
    };
  }, []);
  useEffect(() => {
    send({
      type: 'feedback:visibility',
      visible: configured && (Boolean(auth && verified) || connecting),
    });
    if (!auth) {
      setSelectionUnavailable(false);
      setShowPins(false);
      setVerified(false);
      send({ type: 'feedback:clear' });
    }
  }, [auth, verified, connecting, configured]);
  useEffect(() => {
    document.documentElement.classList.add('toolbar-document');
    void request(
      `/api/embed/${encodeURIComponent(projectId)}?origin=${encodeURIComponent(parentOrigin)}`,
    )
      .then((result) => {
        const info = publicProjectSchema.parse(result);
        setProjectName(info.name);
        setTheme(info.theme);
        send({ type: 'feedback:ready' });
      })
      .catch((failure: unknown) => {
        setError(messageOf(failure));
        setExpanded(true);
        // Parent configuration is also needed to show metadata errors in the correct system mode.
        send({ type: 'feedback:ready' });
      });
  }, []);
  useLayoutEffect(() => {
    applyToolbarTheme(appliedTheme);
  }, [appliedTheme]);
  useEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      applyToolbarTheme(appliedTheme);
    };
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
    };
  }, [appliedTheme]);
  useEffect(() => {
    send({
      type: 'feedback:resize',
      width: expanded ? 382 : mini ? 56 : 292,
      height: selecting ? (error || selectionUnavailable ? 144 : 80) : expanded ? 636 : 56,
    });
  }, [expanded, mini, selecting, error, selectionUnavailable]);
  useEffect(() => {
    if (!auth) return;
    const fail = (failure: unknown) => {
      if (signingOut.current) return;
      setVerified(false);
      if (
        !latestSession.current &&
        (!connectionStore.read() ||
          (failure instanceof ConnectionError && failure.terminal) ||
          (failure instanceof ApiError && [401, 403].includes(failure.status)))
      ) {
        connectionStore.clear();
        latestAuth.current = null;
        setAuth(null);
        setThreads([]);
        setJobs([]);
        forgetDrafts();
      }
      setError(messageOf(failure));
    };
    // Only the latest run of this poll may report a failure, so an older failing
    // request can't undo a newer success. Other cache updates, such as loading
    // earlier feedback, don't hide a failure.
    const runs = latestRuns(fail);
    const run = () => {
      runs.run(refresh);
    };
    const poller = pollWhileVisible(run, () =>
      engaged.current || working.current ? activePollMs : idleRefreshPollMs,
    );
    refreshPoller.current = poller;
    const counter = version;
    return () => {
      runs.cancel();
      poller.stop();
      refreshPoller.current = null;
      counter.current++;
    };
  }, [auth, refresh, page, setJobs, setThreads]);
  useEffect(() => {
    // Opening the toolbar fetches fresh data, unless a run just started, and
    // moves both polls to the fast rate. Going idle only lengthens the next wait.
    if (isEngaged) sessionPoller.current?.wake();
    else sessionPoller.current?.reschedule();
    if (isEngaged || isWorking) refreshPoller.current?.wake();
    else refreshPoller.current?.reschedule();
  }, [isEngaged, isWorking]);
  const receive = useEffectEvent((event: MessageEvent<unknown>) => {
    if (!boundedMessage(event.data)) return;
    const result = z
      .object({
        type: z.string().max(60),
        theme: themeOverridesSchema.optional(),
        url: z.string().max(1500).optional(),
        threadId: z
          .string()
          .regex(/^[\w-]{1,120}$/)
          .optional(),
        systemMode: z.enum(['light', 'dark']).optional(),
        context: contextSchema.optional(),
        found: z.boolean().optional(),
        threadIds: z
          .array(z.string().regex(/^[\w-]{1,120}$/))
          .max(maxPins)
          .optional(),
      })
      .safeParse(event.data);
    if (!result.success) return;
    const data = result.data;
    if (data.type === 'feedback:anchors-found' && data.url === page && data.threadIds)
      setMatchedAnchors({ url: page, threadIds: data.threadIds });
    if (data.type === 'feedback:open-thread' && pinsAuthorized && showPins && data.url === page) {
      const thread = threads.find(
        (thread) =>
          thread.id === data.threadId && pageThreads.some((item) => item.id === thread.id),
      );
      if (!thread) return;
      setActiveDetail(null);
      setActiveId(thread.id);
      setScreen('thread');
      setExpanded(true);
      setDraft('');
      setContext(null);
      setError('');
      send({ type: 'feedback:clear' });
    }
    if (
      (data.type === 'feedback:configure' || data.type === 'feedback:system-theme') &&
      data.systemMode
    )
      setSystemMode(data.systemMode);
    if (data.type === 'feedback:connect' && !auth) setConnecting(true);
    if (data.type === 'feedback:configure') {
      setConfigured(true);
      version.current++;
      cachedThreads.current = [];
      setActiveDetail(null);
      setOverrides(data.theme ?? {});
      setPage(data.url ?? '');
      setShowPins(false);
      loadedPages.current = false;
      setNextBefore(null);
      setThreads([]);
    }
    if (data.type === 'feedback:navigation') {
      version.current++;
      cachedThreads.current = [];
      setActiveDetail(null);
      setPage(data.url ?? '');
      setShowPins(false);
      loadedPages.current = false;
      setNextBefore(null);
      setThreads([]);
      setScreen('list');
      setActiveId(null);
      setDraft('');
      setContext(null);
      send({ type: 'feedback:clear' });
    }
    if (data.type === 'feedback:selected' && auth && data.context) {
      setContext(data.context);
      setScreen('compose');
      setDraft('');
      setError('');
    }
    if (data.type === 'feedback:selection-cancelled') setScreen('list');
    if (data.type === 'feedback:selection-unavailable' && screen === 'selecting')
      setSelectionUnavailable(true);
    if (data.type === 'feedback:anchor-status' && data.found === false)
      setError('This element moved or is ambiguous. The original context is still attached.');
  });
  useEffect(() => {
    const handler = (event: MessageEvent<unknown>) => {
      if (event.origin !== parentOrigin || event.source !== parent) return;
      receive(event);
    };
    window.addEventListener('message', handler);
    return () => {
      window.removeEventListener('message', handler);
    };
  }, []);
  useEffect(() => {
    if (!pending) return;
    const state = { cancelled: false, checking: false };
    let pollingInterval = pending.interval;
    const isCancelled = () => state.cancelled;
    const check = async () => {
      if (state.checking || state.cancelled) return;
      state.checking = true;
      try {
        if (pending.expires < Date.now()) throw new Error('Sign-in request expired. Try again.');
        const result = await exchangeConnection(location.origin, pending.clientId, {
          deviceCode: pending.id,
        });
        if (result.pending) {
          if (result.slowDown) pollingInterval += 5;
          return;
        }
        if (result.connection && !isCancelled()) {
          connectionStore.start(result.connection);
          latestAuth.current = result.connection;
          setAuth(result.connection);
          setPending(null);
          setError('');
        }
      } catch (failure) {
        if (!isCancelled()) {
          setError(messageOf(failure));
          setPending(null);
        }
      } finally {
        state.checking = false;
      }
    };
    let lastCheck = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - lastCheck >= pollingInterval * 1000) {
        lastCheck = Date.now();
        void check();
      }
    }, 1000);
    return () => {
      state.cancelled = true;
      clearInterval(timer);
    };
  }, [pending]);
  const signIn = async () => {
    const popup = window.open('about:blank', 'feedback-signin', 'popup,width=520,height=700');
    try {
      let info = pending;
      if (!info) {
        const grant = deviceConnectionSchema.parse(
          await request('/api/connections/start', {
            method: 'POST',
            body: { kind: 'embed', projectId, parentOrigin },
          }),
        );
        const destination = new URL(grant.verification_uri_complete);
        if (destination.origin !== location.origin || destination.pathname !== '/auth')
          throw new Error('Invalid approval URL.');
        info = {
          id: grant.device_code,
          clientId: grant.clientId,
          code: grant.user_code,
          interval: grant.interval,
          url: destination.href,
          expires: Date.now() + grant.expires_in * 1000,
        };
        setPending(info);
      }
      if (popup) popup.location.href = info.url;
      else setError('Allow popups, then click Sign in again.');
    } catch (failure) {
      popup?.close();
      setError(messageOf(failure));
    }
  };
  const select = () => {
    setExpanded(true);
    setError('');
    setSelectionUnavailable(false);
    if (!auth) return;
    if (role === 'viewer') {
      setError('You have view-only access to this project.');
      return;
    }
    setScreen('selecting');
    send({ type: 'feedback:select' });
  };
  const back = () => {
    setScreen('list');
    setActiveId(null);
    setActiveDetail(null);
    setDraft('');
    setError('');
    send({ type: 'feedback:clear' });
  };
  // Minimizing keeps the open thread and any unsent text for when the toolbar reopens.
  const collapse = () => {
    setExpanded(false);
    if (screen === 'selecting') back();
    else send({ type: 'feedback:clear' });
  };
  const signOut = async () => {
    signingOut.current = true;
    version.current++;
    cachedThreads.current = [];
    setVerified(false);
    setThreads([]);
    setJobs([]);
    replyDrafts.clear();
    try {
      if (sessionUser) await request('/api/auth/sign-out', { method: 'POST', body: {} });
      await connectionStore.signOut();
    } finally {
      latestSession.current = null;
      setSessionUser(null);
      setVerified(false);
      setConnecting(false);
      latestAuth.current = null;
      setAuth(null);
      setThreads([]);
      loadedPages.current = false;
      setNextBefore(null);
      setJobs([]);
      back();
      signingOut.current = false;
    }
  };
  const pinsAuthorized = Boolean(auth?.user && verified && auth.user.id === verifiedUserId);
  const pageThreads = useMemo(
    () =>
      threads.filter(
        (thread) =>
          thread.status === 'open' &&
          new URL(thread.context.url).origin === parentOrigin &&
          (thread.context.url === page ||
            (matchedAnchors.url === page && matchedAnchors.threadIds.includes(thread.id))),
      ),
    [threads, page, matchedAnchors],
  );
  useEffect(() => {
    send({
      type: 'feedback:anchors',
      url: page,
      items: pinsAuthorized
        ? threads
            .filter(
              (thread) =>
                thread.status === 'open' &&
                new URL(thread.context.url).origin === parentOrigin &&
                thread.context.url !== page &&
                thread.context.anchor.selector.length > 0,
            )
            .slice(0, maxPins)
            .map((thread) => ({ threadId: thread.id, selector: thread.context.anchor.selector }))
        : [],
    });
  }, [pinsAuthorized, threads, page]);
  useEffect(() => {
    send({
      type: 'feedback:pins',
      url: page,
      items:
        pinsAuthorized && showPins
          ? pageThreads
              .filter((thread) => thread.context.anchor.selector.length > 0)
              .slice(0, maxPins)
              .map((thread) => ({ threadId: thread.id, selector: thread.context.anchor.selector }))
          : [],
    });
    if (!pinsAuthorized) setShowPins(false);
  }, [pinsAuthorized, showPins, pageThreads, page]);
  const pinsToggle = (
    <Button
      variant={showPins ? 'secondary' : 'ghost'}
      size="icon-sm"
      className={showPins ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}
      aria-label={showPins ? 'Hide feedback pins' : 'Show feedback pins'}
      role="switch"
      aria-checked={showPins}
      title={`Pins for up to ${maxPins} loaded feedback threads`}
      disabled={!pinsAuthorized}
      onClick={() => {
        setShowPins((current) => !current);
      }}
    >
      <MapPin className="size-4" />
    </Button>
  );
  const mutationContext = JSON.stringify([page, auth?.user?.id]);
  const currentContext = useRef(mutationContext);
  const userId = auth?.user?.id;
  const currentUser = useRef(userId);
  const focusedThread = useRef(activeId);
  useEffect(() => {
    currentContext.current = mutationContext;
    currentUser.current = userId;
    focusedThread.current = activeId;
  }, [mutationContext, userId, activeId]);
  const workKeys = useRef(new Map<string, string>());
  const acceptThread = (result: unknown, created = false) => {
    if (currentUser.current !== userId) return null;
    const received = z.object({ thread: threadSchema }).parse(result).thread;
    // The visitor moved to another page. Leave its list alone, but let a send finish.
    if (currentContext.current !== mutationContext) return received;
    const thread = newestThread(received, [cachedDetail.current, ...cachedThreads.current]);
    version.current++;
    const exists = cachedThreads.current.some((item) => item.id === thread.id);
    cachedThreads.current = exists
      ? cachedThreads.current.map((item) => (item.id === thread.id ? thread : item))
      : created
        ? [thread, ...cachedThreads.current]
        : cachedThreads.current;
    setThreads(cachedThreads.current);
    if (created || focusedThread.current === thread.id) setActiveDetail(thread);
    setError('');
    return thread;
  };
  const acceptJob = (result: unknown) => {
    if (currentUser.current !== userId) return null;
    const response = z
      .object({ job: publicJobSchema, thread: threadSchema.optional() })
      .parse(result);
    if (currentContext.current !== mutationContext) return response.job;
    if (response.thread) acceptThread({ thread: response.thread });
    const job = newestJob(response.job, cachedJobs.current);
    version.current++;
    setJobs((previous) =>
      previous.some((item) => item.id === job.id)
        ? previous.map((item) => (item.id === job.id ? job : item))
        : [...previous, job],
    );
    setError('');
    return job;
  };
  const sendWork = async (thread: Thread) => {
    setError('');
    const job = acceptJob(await requestWork(thread, workKeys.current, api));
    if (job?.status === 'queued') toast.success('Sent to agent.');
    else if (job) toast.message(`Work ${job.status}.`);
  };
  // Held here because minimizing closes the composer while feedback is still posting.
  const post = async (queue: boolean) => {
    if (posting || !draft.trim()) return;
    setPosting(queue ? 'send' : 'post');
    await postFeedback(queue).finally(() => {
      setPosting(null);
    });
  };
  const postFeedback = async (queue: boolean) => {
    setError('');
    let thread: Thread | null;
    try {
      thread = acceptThread(
        await api(`/api/projects/${projectId}/threads`, {
          method: 'POST',
          body: { context, body: draft },
        }),
        true,
      );
    } catch (failure) {
      setError(messageOf(failure));
      return;
    }
    if (!thread) return;
    if (currentContext.current === mutationContext) {
      setActiveId(thread.id);
      setScreen('thread');
      setDraft('');
    }
    // The feedback is saved by now, so a failed request leaves it open and ready to send again.
    if (queue) await sendWork(thread).catch((failure: unknown) => toast.error(messageOf(failure)));
  };
  const loadEarlier = () => {
    const current = ++version.current;
    void api(
      `/api/projects/${projectId}/threads?status=open&before=${nextBefore}&origin=${encodeURIComponent(parentOrigin)}`,
    )
      .then((result) => {
        if (current !== version.current) return;
        const page = z
          .object({ threads: z.array(threadSchema), nextBefore: z.number().nullable() })
          .parse(result);
        loadedPages.current = true;
        setNextBefore(page.nextBefore);
        setThreads((previous) => [
          ...previous,
          ...page.threads.filter((thread) => !previous.some((current) => current.id === thread.id)),
        ]);
      })
      .catch((failure: unknown) => {
        setError(messageOf(failure));
      });
  };
  const displayedError =
    error ||
    (auth && screen === 'selecting' && selectionUnavailable
      ? 'This element cannot be identified reliably. Select a containing element.'
      : '');
  const dockShape =
    appliedTheme.radius === 'square'
      ? 'rounded-none'
      : appliedTheme.radius === 'round'
        ? 'rounded-full'
        : 'rounded-lg';
  const dockControlShape =
    appliedTheme.radius === 'square'
      ? 'rounded-none'
      : appliedTheme.radius === 'round'
        ? 'rounded-full'
        : 'rounded-md';
  return (
    <TooltipProvider>
      <Toaster position="top-center" theme={appliedTheme.mode} />
      {selecting ? (
        <section
          aria-label="Element selection"
          className="m-1 flex h-[calc(100dvh-8px)] flex-col overflow-auto rounded-lg border border-border bg-card shadow-sm"
        >
          <div className="flex shrink-0 items-center gap-2.5 px-3 py-2.5">
            <span className="size-2 shrink-0 animate-pulse rounded-full bg-primary" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-foreground">Select an element</p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">Tap or click the page</p>
            </div>
            <Button variant="outline" size="sm" aria-label="Cancel selection" onClick={back}>
              Cancel
            </Button>
            <IconAction label="Minimize toolbar" onClick={collapse}>
              <X className="size-4" />
            </IconAction>
          </div>
          {displayedError ? (
            <p role="alert" className="px-3 pb-3 text-xs leading-4 text-destructive">
              {displayedError}
            </p>
          ) : null}
        </section>
      ) : !expanded ? (
        <div
          className={`m-1 flex h-12 items-center border border-border bg-card shadow-sm ${dockShape} ${mini ? 'justify-center' : 'justify-between gap-0.5 px-1.5'}`}
        >
          {mini ? (
            <IconAction
              label="Open feedback"
              onClick={() => {
                setMini(false);
                setExpanded(true);
              }}
            >
              <span
                className={`grid size-6 place-items-center bg-primary text-primary-foreground ${dockControlShape}`}
              >
                <MessageCircle className="size-3.5" />
              </span>
            </IconAction>
          ) : (
            <>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setExpanded(true);
                }}
                className={`gap-2 pl-1.5 pr-2 text-[13px] font-medium ${dockControlShape}`}
              >
                <span
                  className={`grid size-6 shrink-0 place-items-center bg-primary text-primary-foreground ${dockControlShape}`}
                >
                  <MessageCircle className="size-3.5" />
                </span>
                Feedback
                <Badge
                  variant="secondary"
                  className="h-5 min-w-5 px-1.5 text-[11px] font-medium tabular-nums"
                >
                  {pageThreads.length}
                </Badge>
              </Button>
              <span className="h-4 w-px shrink-0 bg-border" />
              <div className="flex items-center">
                {pinsToggle}
                <IconAction label="Select an element" onClick={select}>
                  <Target className="size-4" />
                </IconAction>
                <IconAction
                  label="Minimize to icon"
                  onClick={() => {
                    setMini(true);
                  }}
                >
                  <X className="size-3.5" />
                </IconAction>
              </div>
            </>
          )}
        </div>
      ) : (
        <section className="m-1 flex h-[calc(100dvh-8px)] max-h-[628px] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-md">
          <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3.5 py-3 sm:px-4">
            <div className="flex min-w-0 flex-1 items-center gap-2.5">
              {['thread', 'compose'].includes(screen) ? (
                <IconAction label="Back to feedback" onClick={back}>
                  <ArrowLeft className="size-4" />
                </IconAction>
              ) : (
                <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
                  <MessageCircle className="size-3.5" />
                </span>
              )}
              <div className="min-w-0">
                <p className="text-[13px] leading-tight font-semibold text-foreground">Feedback</p>
                <p
                  className="mt-0.5 truncate text-[11px] font-normal text-muted-foreground"
                  title={projectName}
                >
                  {projectName}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-0.5">
              {pinsToggle}
              <IconAction label="Minimize toolbar" onClick={collapse}>
                <X className="size-4" />
              </IconAction>
            </div>
          </header>
          {displayedError ? (
            <p
              role="alert"
              className="mx-4 mt-3 rounded-lg border border-destructive/30 bg-destructive/10 p-3 text-xs leading-5 text-destructive"
            >
              {displayedError}
            </p>
          ) : null}
          {!auth ? (
            <div className="flex-1 overflow-auto">
              <Empty
                title="Sign in"
                description="Sign in to view comments and leave feedback on this page."
              >
                <Button onClick={() => void signIn()} size="sm">
                  Sign in to Feedback <ArrowUpRight />
                </Button>
                {pending ? (
                  <p className="font-mono text-xs text-muted-foreground">
                    Approval code: {pending.code}. Confirm this code in the sign-in window.
                  </p>
                ) : null}
              </Empty>
            </div>
          ) : screen === 'compose' && context ? (
            <FeedbackComposer
              anchor={context.anchor}
              draft={draft}
              canSend={role === 'owner'}
              onDraft={setDraft}
              pending={posting}
              onPost={(queue) => void post(queue)}
            />
          ) : screen === 'thread' && active ? (
            <Conversation
              key={active.id}
              thread={active}
              jobs={jobs.filter((job) => job.threadId === active.id)}
              role={role}
              actorId={auth.user?.id}
              drafts={replyDrafts}
              onReply={async (body) =>
                acceptThread(
                  await api(`/api/threads/${active.id}/messages`, {
                    method: 'POST',
                    body: { body },
                  }),
                )
              }
              onReact={async (messageId, emoji) => {
                acceptThread(
                  await api(`/api/threads/${active.id}/reactions`, {
                    method: 'POST',
                    body: { messageId, emoji },
                  }),
                );
              }}
              onSend={sendWork}
              onResolve={async () => {
                acceptThread(
                  await api(`/api/threads/${active.id}`, {
                    method: 'PATCH',
                    body: { status: active.status === 'open' ? 'resolved' : 'open' },
                  }),
                );
              }}
              onHighlight={() => {
                send({ type: 'feedback:highlight', selector: active.context.anchor.selector });
              }}
              onCancel={async (job) => {
                acceptJob(await api(`/api/work/${job.id}/cancel`, { method: 'POST', body: {} }));
              }}
            />
          ) : (
            <PageThreads
              threads={pageThreads}
              jobs={jobs}
              canPost={role !== 'viewer'}
              onOpen={(thread) => {
                setActiveId(thread.id);
                setScreen('thread');
                setError('');
              }}
              onSelect={select}
              onLoadEarlier={nextBefore ? loadEarlier : null}
            />
          )}
          {screen === 'list' ? (
            <footer className="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-muted/20 px-4 py-2.5 text-xs text-muted-foreground">
              <span className="flex min-w-0 items-center gap-2">
                <span className="size-1.5 shrink-0 rounded-full bg-primary" />
                <span
                  className="truncate font-medium"
                  data-feedback-content
                  title={auth?.user?.name}
                >
                  {auth?.user?.name ?? ''}
                </span>
              </span>
              {auth ? (
                <Button
                  variant="ghost"
                  size="xs"
                  className="h-6 text-[11px] text-muted-foreground hover:text-foreground"
                  onClick={() =>
                    void signOut().catch((failure: unknown) => {
                      setError(messageOf(failure));
                    })
                  }
                >
                  Sign out
                </Button>
              ) : null}
            </footer>
          ) : null}
        </section>
      )}
    </TooltipProvider>
  );
}
const nonce = document.querySelector('meta[name=csp-nonce]')?.getAttribute('content') ?? undefined;
createRoot(rootElement()).render(
  <CSPProvider nonce={nonce}>
    <Toolbar />
  </CSPProvider>,
);
