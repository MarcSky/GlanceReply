import type { BusyRequest, FocusMinutes, ReadyState, SettingsPatch, Task } from '@glancereply/contract'
import { TEXT } from './i18n.ts'
import { el, focusWeek, say, TASK_TITLE_MAX, textSection, weekSection } from './kit.ts'
import { FOCUS_MINUTES, hm, type View } from './screens.ts'

// The page on the phone. An Even Hub app is a web page inside the Even Realities app: its script draws the lens,
// and the page itself is what the wearer sees on the phone. It offers what is easier with a keyboard and a big
// screen than with a ring: picking a task and starting focus, the week of focus, and how text is set on the lens.
// Replies are never sent from here, and Telegram and the calendar are set up in the Mini App.

type Api = {
  call<T>(method: string, path: string, body?: unknown): Promise<T>
  refresh(): Promise<void>
}

export function createPhone(api: Api) {
  const root = document.getElementById('app') as HTMLElement
  // The task picked for the next session, and the title being typed: both outlive a redraw.
  let picked: number | null = null
  let draft = ''
  let shown = ''
  let working = false

  // Runs one action and then reads the state again, so the page and the lens show its result together. One at
  // a time: a double tap on a length must not start focus twice, which could leave an extra calendar event.
  async function act(work: () => Promise<unknown>) {
    if (working) return
    working = true
    try {
      await work()
    } catch (e) {
      say(e instanceof Error && e.message === 'too_many' ? TEXT.phone.tooMany : TEXT.phone.failed)
    } finally {
      working = false
    }
    await api.refresh()
  }

  function pairing(code: string, bot: string) {
    return el(
      'section',
      {},
      el('h2', {}, TEXT.phone.pair),
      el('p', { className: 'hero code' }, code),
      el('ol', {}, ...TEXT.phone.pairSteps(bot).map((step) => el('li', {}, step))),
    )
  }

  function taskRow(task: Task | null) {
    const id = task?.id ?? null
    return el(
      'div',
      { className: 'row task' },
      el(
        'label',
        { className: 'pick' },
        el('input', {
          type: 'radio',
          name: 'task',
          checked: picked === id,
          onchange: () => {
            picked = id
          },
        }),
        el('span', {}, task?.title ?? TEXT.phone.noTask),
      ),
      task
        ? el('button', {
            className: 'secondary icon',
            textContent: '✓',
            title: TEXT.phone.done(task.title),
            ariaLabel: TEXT.phone.done(task.title),
            onclick: () => void act(() => api.call('DELETE', `/tasks/${task.id}`)),
          })
        : null,
      // A delete cannot be undone, so it takes a second tap. Not window.confirm: WebViews may not show JS dialogs.
      task
        ? el('button', {
            className: 'danger icon',
            textContent: '🗑',
            title: TEXT.phone.remove(task.title),
            ariaLabel: TEXT.phone.remove(task.title),
            onclick: (e: Event) => {
              const button = e.currentTarget as HTMLButtonElement
              if (button.dataset.armed) return void act(() => api.call('DELETE', `/tasks/${task.id}`))
              button.dataset.armed = '1'
              button.textContent = TEXT.phone.removeSure
            },
          })
        : null,
    )
  }

  function focusSection(state: ReadyState, now: number) {
    const focus = state.focus
    if (focus) {
      const left = Math.max(1, Math.ceil((focus.until - now) / 60_000))
      return el(
        'section',
        {},
        el('h2', {}, TEXT.phone.focus),
        el('p', { className: 'pill' }, TEXT.phone.focusTill(hm(focus.until, state.timeZone), left)),
        focus.task ? el('p', { className: 'line' }, focus.task) : null,
        el('button', {
          className: 'danger',
          textContent: TEXT.phone.endFocus,
          onclick: () => void act(() => api.call('DELETE', '/busy')),
        }),
      )
    }
    if (!state.tasks.some((task) => task.id === picked)) picked = null
    const title = el('input', {
      value: draft,
      maxLength: TASK_TITLE_MAX,
      placeholder: TEXT.phone.newTask,
      autocomplete: 'off',
    })
    title.oninput = () => {
      draft = title.value
    }
    const add = () => {
      const text = title.value.trim()
      if (!text) return title.focus()
      void act(async () => {
        // A task without a day is due at once, so it can be picked for the session about to start.
        picked = (await api.call<Task>('POST', '/tasks', { title: text })).id
        draft = ''
      })
    }
    title.onkeydown = (event) => {
      if (event.key === 'Enter') add()
    }
    const start = (minutes: FocusMinutes) =>
      el('button', {
        textContent: TEXT.phone.minutes(minutes),
        onclick: () =>
          void act(() => api.call('POST', '/busy', { minutes, focus: true, taskId: picked } satisfies BusyRequest)),
      })
    return el(
      'section',
      {},
      el('h2', {}, TEXT.phone.focus),
      el('h3', {}, TEXT.phone.task),
      taskRow(null),
      ...state.tasks.map(taskRow),
      el(
        'div',
        { className: 'row task' },
        title,
        el('button', {
          className: 'icon',
          textContent: '+',
          title: TEXT.phone.addTask,
          ariaLabel: TEXT.phone.addTask,
          onclick: add,
        }),
      ),
      el('h3', {}, TEXT.phone.start),
      el('div', { className: 'row even' }, ...FOCUS_MINUTES.map(start)),
    )
  }

  function ready(state: ReadyState, now: number) {
    // An older backend sends no week, and a malformed one is not drawn: the page then goes without the chart.
    const week = focusWeek(state.week)
    return [
      focusSection(state, now),
      week ? weekSection(week, TEXT.phone.week) : null,
      textSection(
        state.easyRead,
        (easyRead) => void act(() => api.call('PATCH', '/settings', { easyRead } satisfies SettingsPatch)),
      ),
    ]
  }

  return {
    // Called after every poll. The page is rebuilt only when what it shows has changed, so that typing in a
    // field is not cut off every two seconds.
    show(view: View, now: number) {
      const minute = Math.floor(now / 60_000)
      const key =
        view.status === 'ready'
          ? JSON.stringify([view.focus, view.focus && minute, view.tasks, view.easyRead, view.week, view.timeZone])
          : JSON.stringify(view)
      if (key === shown) return
      shown = key
      root.replaceChildren(
        ...(view.status === 'ready'
          ? ready(view, now)
          : view.status === 'pairing'
            ? [pairing(view.code, view.bot)]
            : [el('p', { className: 'hint' }, view.status === 'offline' ? TEXT.phone.offline : TEXT.phone.connecting)]
        ).filter((node) => node !== null),
      )
    },
  }
}
