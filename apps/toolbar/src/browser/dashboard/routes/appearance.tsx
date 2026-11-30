import { useLayoutEffect, useRef, useState } from 'react';
import { Bot, Check, MapPin, MessageCircle, Moon, Monitor, Sun, Target, X } from 'lucide-react';
import { toast } from 'sonner';
import { defaultTheme, themeSchema } from '../../../shared/models.js';
import type { Theme } from '../../../shared/models.js';
import { applyTheme, contrastingForeground, messageOf } from '../../ui.js';
import { cn } from '../../lib/utils.js';
import { Badge } from '../../components/ui/badge.js';
import { Button } from '../../components/ui/button.js';
import { Input } from '../../components/ui/input.js';
import { Label } from '../../components/ui/label.js';
import { Card } from '../../components/ui/card.js';
import { Tabs, TabsList, TabsTrigger } from '../../components/ui/tabs.js';
import { Choice, PageHeading, Person, Section } from '../../components/common.js';

import type { ProjectWithRole } from '../models.js';
import { useProject } from '../project-layout.js';

const accentPresets: readonly { color: string; label: string }[] = [
  { color: '#171717', label: 'Neutral' },
  { color: '#0070f3', label: 'Blue' },
  { color: '#6d28d9', label: 'Violet' },
  { color: '#047857', label: 'Emerald' },
  { color: '#be123c', label: 'Rose' },
  { color: '#b45309', label: 'Amber' },
  { color: '#0647ff', label: 'Cobalt' },
];

function ToolbarPreview({ theme, name }: { theme: Theme; name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const media = matchMedia('(prefers-color-scheme: dark)');
    const update = () => {
      if (ref.current) applyTheme(theme, ref.current);
    };
    update();
    media.addEventListener('change', update);
    return () => {
      media.removeEventListener('change', update);
    };
  }, [theme]);
  const dockShape =
    theme.radius === 'square'
      ? 'rounded-none'
      : theme.radius === 'round'
        ? 'rounded-full'
        : 'rounded-lg';
  const dockControlShape =
    theme.radius === 'square'
      ? 'rounded-none'
      : theme.radius === 'round'
        ? 'rounded-full'
        : 'rounded-md';
  return (
    <div ref={ref} data-theme-scope="" className="grid w-full max-w-[356px] gap-4">
      <Card className="gap-0 overflow-hidden rounded-xl border border-border bg-card py-0 shadow-lg shadow-black/10">
        <div className="flex items-center justify-between border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
              <MessageCircle className="size-3.5" />
            </span>
            <div className="min-w-0">
              <p className="text-[13px] leading-tight font-semibold text-foreground">Feedback</p>
              <p
                data-feedback-content
                className="mt-0.5 truncate text-[11px] font-normal text-muted-foreground"
                title={name}
              >
                {name}
              </p>
            </div>
          </div>
          <Button
            variant="ghost"
            size="icon-xs"
            className="text-muted-foreground"
            aria-label="Example close button"
          >
            <X className="size-3.5" />
          </Button>
        </div>
        <div className="p-4">
          <div className="mb-4 rounded-lg border border-border bg-muted/40 p-3">
            <code className="block font-mono text-[11px] font-medium text-foreground">
              [data-feedback-id=&quot;hero-button&quot;]
            </code>
            <p className="mt-1 text-xs text-muted-foreground">Get started</p>
          </div>
          <div className="mb-4 flex gap-2.5">
            <Person name="Alex Morgan" small />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <strong className="text-xs font-medium text-foreground">Alex Morgan</strong>
                <span className="text-[11px] text-muted-foreground">Just now</span>
              </div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-foreground">
                Could we give this button a little more space?
              </p>
              <div className="mt-2 flex gap-1.5">
                <Button variant="outline" size="xs" className="h-7 px-2 text-xs">
                  👍 2
                </Button>
                <Button variant="outline" size="xs" className="h-7 px-2 text-xs">
                  👀
                </Button>
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between gap-3">
            <Button size="sm">
              <Bot /> Send to agent
            </Button>
          </div>
        </div>
        <div className="flex items-center justify-between border-t border-border bg-muted/20 px-4 py-2.5 text-[11px] text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="size-1.5 rounded-full bg-primary" />
            Alex Morgan
          </span>
          <span>Sign out</span>
        </div>
      </Card>
      <div
        className={cn(
          'flex w-full',
          theme.placement === 'bottom-left' ? 'justify-start' : 'justify-end',
        )}
      >
        <div
          aria-hidden="true"
          className={cn(
            'inline-flex h-11 items-center gap-1.5 border border-border bg-card px-2 text-card-foreground shadow-md shadow-black/10',
            dockShape,
          )}
        >
          <span
            className={cn(
              'grid size-6 place-items-center bg-primary text-primary-foreground',
              dockControlShape,
            )}
          >
            <MessageCircle className="size-3.5" />
          </span>
          <span className="px-0.5 text-xs font-medium text-foreground">Feedback</span>
          <Badge variant="secondary" className="h-5 min-w-5 px-1.5 text-[11px] tabular-nums">
            2
          </Badge>
          <span className="mx-0.5 h-3.5 w-px bg-border" />
          <span className="grid size-7 place-items-center text-muted-foreground">
            <MapPin className="size-3.5" />
          </span>
          <span className="grid size-7 place-items-center text-muted-foreground">
            <Target className="size-3.5" />
          </span>
        </div>
      </div>
    </div>
  );
}
function Appearance({
  project,
  onSave,
}: {
  project: ProjectWithRole;
  onSave: (input: unknown) => Promise<void>;
}) {
  const [draft, setDraft] = useState(project.theme);
  const [busy, setBusy] = useState(false);
  const saved = JSON.stringify(draft) === JSON.stringify(project.theme);
  const change = (patch: Partial<Theme>) => {
    setDraft((previous) => themeSchema.parse({ ...previous, ...patch }));
  };
  return (
    <>
      <PageHeading
        title="Appearance"
        description="Customize how the embedded toolbar looks and sits on your website."
      />
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-2">
        <Section
          title="Toolbar theme"
          description="Defaults to a neutral light/dark theme that blends into most sites."
        >
          <div className="grid gap-6">
            <div className="grid gap-2.5">
              <Label className="text-[13px] font-medium">Color mode</Label>
              <Tabs
                value={draft.mode}
                onValueChange={(value) => {
                  change({ mode: themeSchema.shape.mode.parse(value) });
                }}
              >
                <TabsList className="grid h-16 w-full grid-cols-3 gap-2.5 bg-transparent p-0">
                  {[
                    { id: 'light', icon: Sun },
                    { id: 'dark', icon: Moon },
                    { id: 'system', icon: Monitor },
                  ].map(({ id, icon: Icon }) => (
                    <TabsTrigger
                      key={id}
                      value={id}
                      className="flex h-full min-w-0 flex-col gap-1.5 rounded-lg border border-border bg-card px-2 text-xs font-medium capitalize text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground data-active:border-foreground data-active:bg-secondary data-active:text-foreground sm:px-4"
                    >
                      <Icon className="size-4" />
                      {id}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
            <div className="grid gap-2.5">
              <Label htmlFor="accent" className="text-[13px] font-medium">
                Accent color
              </Label>
              <div className="flex flex-wrap gap-2.5">
                {accentPresets.map(({ color, label }) => {
                  const selected = draft.accent.toLowerCase() === color.toLowerCase();
                  return (
                    <Button
                      key={color}
                      variant="ghost"
                      size="icon-sm"
                      title={label}
                      aria-label={`Use ${color}`}
                      aria-pressed={selected}
                      className={cn(
                        'size-8 rounded-full border-2 border-card p-0 ring-1 ring-border transition-transform hover:scale-105',
                        selected && 'ring-2 ring-foreground',
                      )}
                      style={{ backgroundColor: color, color: contrastingForeground(color) }}
                      onClick={() => {
                        change({ accent: color });
                      }}
                    >
                      {selected ? <Check className="size-3.5 stroke-[2.5]" /> : null}
                    </Button>
                  );
                })}
              </div>
              <div className="flex gap-2">
                <Input
                  id="accent"
                  type="color"
                  className="size-9 shrink-0 cursor-pointer p-1"
                  value={draft.accent}
                  onChange={(event) => {
                    change({ accent: event.target.value });
                  }}
                />
                <Input
                  key={draft.accent}
                  aria-label="Accent hex value"
                  defaultValue={draft.accent}
                  maxLength={7}
                  className="h-9 font-mono text-xs"
                  onBlur={(event) => {
                    const next = themeSchema.shape.accent.safeParse(event.target.value);
                    if (next.success) change({ accent: next.data });
                    else toast.error('Use a six-digit hex color.');
                  }}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Choice
                label="Corners"
                value={draft.radius}
                options={['square', 'soft', 'round'].map((value) => ({
                  value,
                  label: value.slice(0, 1).toUpperCase() + value.slice(1),
                }))}
                onChange={(value) => {
                  change({ radius: themeSchema.shape.radius.parse(value) });
                }}
              />
              <Choice
                label="Spacing"
                value={draft.density}
                options={['comfortable', 'compact'].map((value) => ({
                  value,
                  label: value.slice(0, 1).toUpperCase() + value.slice(1),
                }))}
                onChange={(value) => {
                  change({ density: themeSchema.shape.density.parse(value) });
                }}
              />
            </div>
            <Choice
              label="Position on the website"
              value={draft.placement}
              options={[
                { value: 'bottom-right', label: 'Bottom right' },
                { value: 'bottom-left', label: 'Bottom left' },
              ]}
              onChange={(value) => {
                change({ placement: themeSchema.shape.placement.parse(value) });
              }}
            />
            <div className="flex flex-wrap items-center gap-3 border-t border-border pt-5">
              {project.role === 'owner' ? (
                <>
                  <Button
                    disabled={busy || saved}
                    onClick={() => {
                      setBusy(true);
                      void onSave({ theme: draft })
                        .then(() => toast.success('Theme saved.'))
                        .catch((failure: unknown) => toast.error(messageOf(failure)))
                        .finally(() => {
                          setBusy(false);
                        });
                    }}
                  >
                    Save appearance
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setDraft(defaultTheme);
                    }}
                  >
                    Reset defaults
                  </Button>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">Only owners can save the theme.</p>
              )}
              <span className="text-xs text-muted-foreground">
                {saved ? 'All changes saved' : 'Unsaved changes'}
              </span>
            </div>
          </div>
        </Section>
        <div className="min-w-0">
          <Card className="gap-0 overflow-hidden rounded-xl py-0 shadow-2xs">
            <div className="flex items-center justify-between border-b border-border px-6 py-4">
              <div>
                <h3 className="text-[15px] font-semibold tracking-tight">Live preview</h3>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Expanded panel and collapsed floating dock
                </p>
              </div>
              <Badge variant="secondary" className="text-[11px] capitalize">
                {draft.mode}
              </Badge>
            </div>
            <div className="preview-dots flex min-h-[440px] items-center justify-center bg-muted/40 p-6">
              <ToolbarPreview theme={draft} name={project.name} />
            </div>
          </Card>
        </div>
      </div>
    </>
  );
}

export default function AppearanceRoute() {
  const { project, saveProject } = useProject();
  return <Appearance key={project.id} project={project} onSave={saveProject} />;
}
