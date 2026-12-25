import { useState } from 'react';
import { Bot, Loader2 } from 'lucide-react';
import type { Thread } from '../../shared/models.js';
import { ComposerBox, composerField, ElementSummary, submitOnShortcut } from './conversation.js';
import { cn } from '../lib/utils.js';
import { Button } from './ui/button.js';
import { Label } from './ui/label.js';
import { Textarea } from './ui/textarea.js';

export function FeedbackComposer({
  anchor,
  draft,
  canSend,
  onDraft,
  onPost,
}: {
  anchor: Thread['context']['anchor'];
  draft: string;
  canSend: boolean;
  onDraft: (text: string) => void;
  onPost: (send: boolean) => Promise<void>;
}) {
  const [pending, setPending] = useState<'post' | 'send' | null>(null);
  const post = (send: boolean) => {
    if (pending || !draft.trim()) return;
    setPending(send ? 'send' : 'post');
    void onPost(send).finally(() => {
      setPending(null);
    });
  };
  return (
    <form
      className="grid flex-1 content-start gap-3 overflow-auto p-4"
      onSubmit={(event) => {
        event.preventDefault();
        post(false);
      }}
    >
      <ElementSummary anchor={anchor} />
      <Label htmlFor="comment" className="text-[13px] font-medium">
        What would you like to change?
      </Label>
      <ComposerBox>
        <Textarea
          id="comment"
          value={draft}
          onChange={(event) => {
            onDraft(event.target.value);
          }}
          onKeyDown={submitOnShortcut}
          placeholder="Describe the change…"
          maxLength={8000}
          required
          className={cn(composerField, 'max-h-64 min-h-28')}
          autoFocus
        />
        <div className="flex flex-wrap items-center justify-end gap-1.5 p-2 pt-1">
          <Button
            type="submit"
            size="sm"
            variant={canSend ? 'ghost' : 'default'}
            title="Command or Control + Enter"
            disabled={pending !== null || !draft.trim()}
          >
            {pending === 'post' ? <Loader2 className="animate-spin" /> : null}
            {pending === 'post' ? 'Posting…' : 'Post feedback'}
          </Button>
          {canSend ? (
            <Button
              type="button"
              size="sm"
              disabled={pending !== null || !draft.trim()}
              onClick={() => {
                post(true);
              }}
            >
              {pending === 'send' ? <Loader2 className="animate-spin" /> : <Bot />}
              {pending === 'send' ? 'Sending to agent…' : 'Send to agent'}
            </Button>
          ) : null}
        </div>
      </ComposerBox>
      <p className="text-[11px] text-muted-foreground">Visible to project members</p>
    </form>
  );
}
