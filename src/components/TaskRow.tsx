import { useState, useRef, MouseEvent, ChangeEvent, CSSProperties } from 'react';
import { TodoItem, TodoList } from '../types/todo';
import { StarIcon } from './Icons';
import { EmojiText } from '../lib/emoji';

const SAND_GRAINS = Array.from({ length: 40 }, (_, i) => {
  const xPct = ((i * 23 + 7) % 94) + 3;
  const yPct = ((i * 37 + 11) % 76) + 12;
  const dx = 28 + ((i * 19) % 58);
  const dy = ((i % 2 === 0 ? -1 : 1) * (10 + ((i * 13) % 28)));
  const delay = Math.round((xPct / 100) * 180);
  const size = 2 + (i % 3);
  return { xPct, yPct, dx, dy, delay, size };
});

interface TaskRowProps {
  item: TodoItem;
  index?: number;
  lists: TodoList[];
  selected: boolean;
  highlighted?: boolean;
  selectedIds?: Set<string>;
  todayStr: string;
  tomorrowStr: string;
  showListMeta: boolean;
  reorderable?: boolean;
  sandState?: 'dissolve' | 'materialize' | null;
  clipboardState?: 'copy' | 'cut' | null;
  blockedCount?: number;
  onStartFocus?: (item: TodoItem, minutes?: number) => void;
  onTagClick?: (tag: string) => void;
  onReorder?: (draggedItemId: string, targetItemId: string, insertAfter: boolean) => void | Promise<void>;
  onToggleDone: (item: TodoItem) => void;
  onToggleImportant: (item: TodoItem) => void;
  onOpen: (e: MouseEvent<HTMLButtonElement>, item: TodoItem) => void;
  onLongPress?: (item: TodoItem, coords?: { x: number; y: number }) => void;
  onDelete?: (item: TodoItem) => void;
  onContextMenu: (e: React.MouseEvent<HTMLLIElement>, item: TodoItem) => void;
}

export function TaskRow({
  item,
  index,
  lists,
  selected,
  highlighted = false,
  selectedIds,
  todayStr,
  tomorrowStr,
  showListMeta,
  reorderable = false,
  sandState = null,
  clipboardState = null,
  blockedCount = 0,
  onStartFocus,
  onTagClick,
  onReorder,
  onToggleDone,
  onToggleImportant,
  onOpen,
  onLongPress,
  onDelete,
  onContextMenu,
}: TaskRowProps) {
  const [swipeX, setSwipeX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [touchDragY, setTouchDragY] = useState(0);
  const swipeStartRef = useRef<{ x: number; y: number; active: boolean; thresholdCrossed: boolean } | null>(null);
  const touchOriginRef = useRef<{ x: number; y: number } | null>(null);
  const lastDropElRef = useRef<HTMLElement | null>(null);
  const touchReorderRef = useRef<{
    ready: boolean;
    active: boolean;
    startX: number;
    startY: number;
    targetId: string | null;
    insertAfter: boolean;
  } | null>(null);
  const [popping, setPopping] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dropPosition, setDropPosition] = useState<'before' | 'after' | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const longPressedRef = useRef(false);

  const SWIPE_COMPLETE_THRESHOLD = 72;
  const SWIPE_DELETE_THRESHOLD = -85;
  const LONG_PRESS_SLOP_PX = 8;

  const clearTouchDropIndicator = () => {
    if (lastDropElRef.current) {
      lastDropElRef.current.classList.remove('drop-before', 'drop-after');
      lastDropElRef.current = null;
    }
  };

  const clearLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };
  const listName = lists.find((list) => list.id === item.listId)?.title ?? 'Tasks';
  const hasMeta = Boolean(
    showListMeta || item.dueDate || item.reminderAtMs ||
    (item.repeat && item.repeat !== 'none') || item.myDayDate === todayStr ||
    item.steps.length || item.notes || item.attachments?.length ||
    item.priority || item.estimateMinutes || item.tags?.length ||
    item.comments?.length || (item.focusMinutes ?? 0) > 0 || blockedCount > 0
  );

  const handleToggleImportant = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (!item.important) {
      setPopping(true);
      window.setTimeout(() => setPopping(false), 150);
    }
    onToggleImportant(item);
  };

  const handleCheckbox = (event: ChangeEvent<HTMLInputElement>) => {
    event.stopPropagation();
    onToggleDone(item);
  };

  const handleDragStart = (event: React.DragEvent<HTMLLIElement>) => {
    const target = event.target;
    if (target instanceof Element && target.closest('input, .star-btn')) {
      event.preventDefault();
      return;
    }
    const draggedIds = selectedIds && selectedIds.has(item.id) && selectedIds.size > 1
      ? Array.from(selectedIds)
      : [item.id];
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', item.id);
    event.dataTransfer.setData('application/x-todo-items', JSON.stringify(draggedIds));
    setDragging(true);
  };

  const handleDragOver = (event: React.DragEvent<HTMLLIElement>) => {
    if (!reorderable) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const bounds = event.currentTarget.getBoundingClientRect();
    setDropPosition(event.clientY >= bounds.top + bounds.height / 2 ? 'after' : 'before');
  };

  const handleDrop = (event: React.DragEvent<HTMLLIElement>) => {
    if (!reorderable) return;
    event.preventDefault();
    const draggedItemId = event.dataTransfer.getData('text/plain');
    const bounds = event.currentTarget.getBoundingClientRect();
    const insertAfter = event.clientY >= bounds.top + bounds.height / 2;
    setDropPosition(null);
    if (draggedItemId && draggedItemId !== item.id) {
      void onReorder?.(draggedItemId, item.id, insertAfter);
    }
  };

  return (
    <li
      data-flip-id={item.id}
      style={{
        ...(typeof index === 'number' ? ({ '--row-index': index } as CSSProperties) : {}),
        ...(dragging ? {
          touchAction: 'none',
          pointerEvents: touchDragY ? 'none' : undefined,
          transform: touchDragY ? `translateY(${touchDragY}px) scale(1.02)` : 'scale(1.02)',
          boxShadow: '0 10px 28px rgba(0, 0, 0, 0.35)',
          zIndex: 25,
          transition: touchDragY ? 'none' : 'transform 0.15s ease, box-shadow 0.15s ease',
        } : {}),
      }}
      data-task-id={item.id}
      className={`task-row ${hasMeta ? 'has-meta' : ''} ${item.done ? 'done' : ''} ${blockedCount > 0 && !item.done ? 'blocked' : ''} ${selected ? 'selected' : ''} ${highlighted ? 'command-highlight' : ''} ${dragging ? 'dragging' : ''} ${dropPosition ? `drop-${dropPosition}` : ''} ${sandState ? `sand-${sandState}` : ''} ${clipboardState ? `clipboard-${clipboardState}` : ''}`}
      draggable={!window.matchMedia('(max-width: 767px)').matches}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragLeave={(event) => {
        const relatedTarget = event.relatedTarget;
        if (relatedTarget instanceof Node && event.currentTarget.contains(relatedTarget)) return;
        setDropPosition(null);
      }}
      onDrop={handleDrop}
      onDragEnd={() => {
        setDragging(false);
        setDropPosition(null);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        if (window.matchMedia('(max-width: 767px)').matches) return;
        onContextMenu(event, item);
      }}
      onClick={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('input, .star-btn, .task-body')) return;
        if (longPressedRef.current) {
          longPressedRef.current = false;
          return;
        }
        onOpen(event as unknown as MouseEvent<HTMLButtonElement>, item);
      }}
      onTouchStart={(event) => {
        const target = event.target;
        if (target instanceof Element && target.closest('input, .star-btn, .task-meta-tag')) return;
        const touch = event.touches[0];
        const coords = touch ? { x: touch.clientX, y: touch.clientY } : undefined;
        const isMobile = window.matchMedia('(max-width: 767px)').matches;
        if (touch && isMobile) {
          touchOriginRef.current = { x: touch.clientX, y: touch.clientY };
          swipeStartRef.current = {
            x: touch.clientX,
            y: touch.clientY,
            active: false,
            thresholdCrossed: false,
          };
        } else {
          touchOriginRef.current = null;
          swipeStartRef.current = null;
        }
        if (reorderable && touch && isMobile) {
          touchReorderRef.current = {
            ready: false,
            active: false,
            startX: touch.clientX,
            startY: touch.clientY,
            targetId: null,
            insertAfter: false,
          };
        } else {
          touchReorderRef.current = null;
        }
        clearLongPress();
        longPressedRef.current = false;
        longPressTimerRef.current = window.setTimeout(() => {
          longPressedRef.current = true;
          swipeStartRef.current = null;
          if (touchReorderRef.current) {
            touchReorderRef.current.ready = true;
            setDragging(true);
            try {
              navigator.vibrate?.(15);
            } catch {
              // ignore unsupported vibrate
            }
          } else {
            try {
              navigator.vibrate?.(12);
            } catch {
              // ignore unsupported vibrate
            }
            onLongPress?.(item, coords);
          }
        }, 420);
      }}
      onTouchMove={(event) => {
        const reorder = touchReorderRef.current;
        if (reorder?.ready && event.touches.length === 1) {
          const touch = event.touches[0];
          const dy = touch.clientY - reorder.startY;
          if (!reorder.active && Math.abs(dy) > 8) {
            reorder.active = true;
            setDragging(true);
            swipeStartRef.current = null;
          }
          if (reorder.active) {
            setTouchDragY(dy);
            const el = document.elementFromPoint(touch.clientX, touch.clientY)?.closest('li.task-row[data-flip-id]');
            if (el instanceof HTMLElement && el.dataset.flipId && el.dataset.flipId !== item.id) {
              const rect = el.getBoundingClientRect();
              const insertAfter = touch.clientY > rect.top + rect.height / 2;
              reorder.targetId = el.dataset.flipId;
              reorder.insertAfter = insertAfter;
              if (lastDropElRef.current && lastDropElRef.current !== el) {
                lastDropElRef.current.classList.remove('drop-before', 'drop-after');
              }
              el.classList.toggle('drop-after', insertAfter);
              el.classList.toggle('drop-before', !insertAfter);
              lastDropElRef.current = el;
            } else {
              clearTouchDropIndicator();
            }
            return;
          }
        }
        const origin = touchOriginRef.current;
        if (origin && event.touches.length === 1) {
          const t = event.touches[0];
          if (
            Math.abs(t.clientX - origin.x) > LONG_PRESS_SLOP_PX ||
            Math.abs(t.clientY - origin.y) > LONG_PRESS_SLOP_PX
          ) {
            clearLongPress();
            if (!reorder?.ready) {
              touchReorderRef.current = null;
            }
          }
        } else {
          clearLongPress();
          if (!reorder?.ready) {
            touchReorderRef.current = null;
          }
        }
        const start = swipeStartRef.current;
        if (!start || event.touches.length !== 1) return;
        const touch = event.touches[0];
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        const canSwipeLeft = Boolean(onDelete);
        const canSwipeRight = true;
        if (!start.active) {
          // Do not steal edge-back gestures starting within 28px of viewport edges
          const nearEdge = start.x <= 28 || (window.innerWidth > 0 && start.x >= window.innerWidth - 28);
          if (nearEdge) {
            swipeStartRef.current = null;
            return;
          }
          if (
            ((dx < -10 && canSwipeLeft) || (dx > 10 && canSwipeRight)) &&
            Math.abs(dx) > Math.abs(dy) * 1.25
          ) {
            start.active = true;
            setIsSwiping(true);
            clearLongPress();
          } else if (Math.abs(dy) > 10) {
            swipeStartRef.current = null;
            return;
          }
        }
        if (start.active) {
          const minX = canSwipeLeft ? -140 : 0;
          const maxX = canSwipeRight ? 128 : 0;
          const nextX = Math.max(minX, Math.min(maxX, dx));
          const crossed = nextX <= SWIPE_DELETE_THRESHOLD || nextX >= SWIPE_COMPLETE_THRESHOLD;
          if (crossed && !start.thresholdCrossed) {
            start.thresholdCrossed = true;
            try {
              navigator.vibrate?.(10);
            } catch {
              // ignore unsupported vibrate
            }
          } else if (!crossed) {
            start.thresholdCrossed = false;
          }
          setSwipeX(nextX);
        }
      }}
      onTouchEnd={() => {
        clearLongPress();
        clearTouchDropIndicator();
        touchOriginRef.current = null;
        setDragging(false);
        setTouchDragY(0);
        const reorder = touchReorderRef.current;
        touchReorderRef.current = null;
        if (reorder?.ready) {
          if (reorder.active && reorder.targetId) {
            void onReorder?.(item.id, reorder.targetId, reorder.insertAfter);
          } else {
            onLongPress?.(item, { x: reorder.startX, y: reorder.startY });
          }
        }
        if (swipeStartRef.current?.active) {
          if (swipeX <= SWIPE_DELETE_THRESHOLD && onDelete) {
            onDelete(item);
          } else if (swipeX >= SWIPE_COMPLETE_THRESHOLD) {
            onToggleDone(item);
          }
          setSwipeX(0);
          setIsSwiping(false);
        }
        swipeStartRef.current = null;
      }}
      onTouchCancel={() => {
        clearLongPress();
        clearTouchDropIndicator();
        touchOriginRef.current = null;
        setDragging(false);
        setTouchDragY(0);
        touchReorderRef.current = null;
        swipeStartRef.current = null;
        setSwipeX(0);
        setIsSwiping(false);
      }}
    >
      {swipeX > 0 && (
        <div
          className={`task-swipe-complete-bg ${swipeX >= SWIPE_COMPLETE_THRESHOLD ? 'ready' : ''}`}
          aria-hidden="true"
        >
          <span className="task-swipe-action-inner">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              {item.done ? (
                <>
                  <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
                  <path d="M3 3v5h5" />
                </>
              ) : (
                <path d="M20 6 9 17l-5-5" />
              )}
            </svg>
            <span>{item.done ? 'Undo' : 'Done'}</span>
          </span>
        </div>
      )}
      {swipeX < 0 && (
        <div
          className={`task-swipe-delete-bg ${swipeX <= SWIPE_DELETE_THRESHOLD ? 'ready' : ''}`}
          aria-hidden="true"
        >
          <span className="task-swipe-action-inner">
            <span>Delete</span>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
            </svg>
          </span>
        </div>
      )}
      <div
        className="task-row-slide"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'inherit',
          width: '100%',
          transform: swipeX ? `translateX(${swipeX}px)` : undefined,
          transition: isSwiping ? 'none' : 'transform 0.2s ease',
        }}
      >
      <label className="task-check-hit" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          className="circle-check"
          checked={item.done}
          onChange={handleCheckbox}
          aria-label={`${item.done ? 'Mark incomplete' : 'Mark complete'}: ${item.text}`}
        />
      </label>
      <button
        type="button"
        className="task-body"
        onClick={(event) => {
          if (longPressedRef.current) {
            longPressedRef.current = false;
            event.preventDefault();
            return;
          }
          onOpen(event, item);
        }}
      >
        <span className="task-title" title={item.text}><EmojiText text={item.text} /></span>
        {hasMeta && (
          <div className="task-meta">
            {showListMeta && <span><EmojiText text={listName} /></span>}
            {item.myDayDate === todayStr && (
              <span className="task-meta-icon" title="In My Day">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
                My Day
              </span>
            )}
            {item.dueDate && (
              <span className={`task-meta-icon ${item.dueDate < todayStr ? 'due-overdue' : item.dueDate === todayStr ? 'due-today' : ''}`}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" /><path d="M16 2v4M8 2v4M3 10h18" /></svg>
                Due {item.dueDate === todayStr ? 'Today' : item.dueDate === tomorrowStr ? 'Tomorrow' : item.dueDate}
              </span>
            )}
            {item.reminderAtMs && (
              <span className="task-meta-icon" title={`Reminder ${new Date(item.reminderAtMs).toLocaleString()}`}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.73 21a2 2 0 0 1-3.46 0" /></svg>
                Reminder
              </span>
            )}
            {item.repeat && item.repeat !== 'none' && (
              <span className="task-meta-icon" title={`Repeats ${item.repeat}`}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M17 1l4 4-4 4M3 11V9a4 4 0 0 1 4-4h14M7 23l-4-4 4-4M21 13v2a4 4 0 0 1-4 4H3" /></svg>
                Repeat
              </span>
            )}
            {item.steps.length > 0 && (
              <span className="task-meta-icon" title="Steps">✓ {item.steps.filter((step) => step.done).length}/{item.steps.length}</span>
            )}
            {item.notes && (
              <span className="task-meta-icon">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5" /></svg>
                Note
              </span>
            )}
            {!!item.attachments?.length && (
              <span className="task-meta-icon" title="Files">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21.4 11.1l-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" /></svg>
                {item.attachments.length}
              </span>
            )}
            {item.priority && (
              <span className={`task-meta-badge prio-${item.priority}`} title={`Priority ${item.priority.toUpperCase()}`}>
                {item.priority.toUpperCase()}
              </span>
            )}
            {item.estimateMinutes && (
              <span className="task-meta-icon" title={`Estimated effort: ${item.estimateMinutes} min`}>
                ~{item.estimateMinutes >= 60 ? `${Number((item.estimateMinutes / 60).toFixed(1))}h` : `${item.estimateMinutes}m`}
              </span>
            )}
            {(item.focusMinutes ?? 0) > 0 && (
              <span className="task-meta-icon" title={`Focused ${item.focusMinutes} min`}>
                ⏱ {item.focusMinutes}m
              </span>
            )}
            {blockedCount > 0 && !item.done && (
              <span className="task-meta-badge task-meta-blocked" title={`Waiting on ${blockedCount} incomplete task(s)`}>
                ⏳ Waiting ({blockedCount})
              </span>
            )}
            {!!item.comments?.length && (
              <span className="task-meta-icon" title={`${item.comments.length} comment(s)`}>
                💬 {item.comments.length}
              </span>
            )}
            {(item.tags ?? []).map((tag) => (
              <span
                key={tag}
                className="task-meta-tag"
                onClick={(e) => {
                  if (!onTagClick) return;
                  e.stopPropagation();
                  onTagClick(tag);
                }}
                title={`Filter by #${tag}`}
              >
                #{tag}
              </span>
            ))}
          </div>
        )}
      </button>
      {onStartFocus && !item.done && (
        <button
          type="button"
          className="task-focus-btn"
          onClick={(e) => {
            e.stopPropagation();
            onStartFocus(item);
          }}
          title="Start focus timer"
          aria-label={`Start focus timer for ${item.text}`}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="13" r="8" />
            <path d="M12 9v4l2.5 1.5" />
            <path d="M9 2h6" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className={`star-btn ${item.important ? 'active' : ''} ${popping ? 'popping' : ''}`}
        onClick={handleToggleImportant}
        title={item.important ? 'Remove importance' : 'Mark as important'}
        aria-label={item.important ? 'Remove importance' : 'Mark as important'}
      >
        {item.important ? <StarIcon filled size={20} className="star-icon" /> : <StarIcon size={20} className="star-icon" />}
      </button>
      {sandState && (
        <span className="sand-particles" aria-hidden="true">
          {SAND_GRAINS.map((g, idx) => (
            <span
              key={idx}
              className="sand-grain"
              style={{
                left: `${g.xPct}%`,
                top: `${g.yPct}%`,
                width: `${g.size}px`,
                height: `${g.size}px`,
                '--sx': `${g.dx}px`,
                '--sy': `${g.dy}px`,
                '--sd': `${g.delay}ms`,
              } as CSSProperties}
            />
          ))}
        </span>
      )}
      </div>
    </li>
  );
}
