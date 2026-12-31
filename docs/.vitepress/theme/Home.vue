<script setup lang="ts">
import { onBeforeUnmount, ref } from 'vue'
import { useData, withBase } from 'vitepress'
import Shot from './Shot.vue'
import StateShape from './StateShape.vue'
import consoleImage from '../../images/home.webp'
import consolePhone from '../../images/home-phone.webp'
import rolledImage from '../../images/deployment-rolled-back.webp'
import rolledPhone from '../../images/deployment-rolled-back-phone.webp'
import monitoringImage from '../../images/monitoring.webp'
import monitoringPhone from '../../images/monitoring-phone.webp'

interface Task {
  title: string
  where: string
  steps: string[]
  code?: string
  note?: string
  link: string
  linkText: string
}

interface Group {
  text: string
  items: { text: string; link: string }[]
}

const { frontmatter: page, theme } = useData()
const tasks = page.value.tasks as Task[]
// The list of pages is the sidebar's, so a new page shows here too.
const groups = theme.value.sidebar as Group[]

const picked = ref(0)

/** The command, to be broken after a slash rather than inside a word. What it is piped to stays on one line. */
const [download, pipe] = (page.value.install.command as string).split(/(?=\| )/)
const pieces = download.split(/(?<=[^/:]\/)/)

const copied = ref(false)
let timer: ReturnType<typeof setTimeout> | undefined
async function copy() {
  await navigator.clipboard.writeText(page.value.install.command)
  copied.value = true
  clearTimeout(timer)
  timer = setTimeout(() => (copied.value = false), 2000)
}
onBeforeUnmount(() => clearTimeout(timer))

/** Splits `Press *Create*.` into plain and strong parts: the only markup the words of the page use. */
const parts = (text: string) => text.split('*').map((value, i) => ({ value, strong: i % 2 === 1 }))
</script>

<template>
  <div class="home">
    <header class="intro">
      <div>
        <h1>{{ page.heading }}</h1>
        <p class="lead">{{ page.lead }}</p>
        <p class="actions">
          <a v-for="(action, i) in page.actions" :key="action.link" class="key" :class="{ main: i === 0 }" :href="withBase(action.link)">{{ action.text }}</a>
        </p>
      </div>
      <section class="pane install" aria-labelledby="install">
        <h2 id="install">{{ page.install.title }}</h2>
        <p>{{ page.install.needs }}</p>
        <div class="command">
          <code><template v-for="(piece, i) in pieces" :key="i">{{ piece }}<wbr /></template><span class="pipe">{{ pipe }}</span></code>
          <button type="button" class="key" @click="copy">
            <span aria-live="polite">{{ copied ? 'Copied' : 'Copy' }}</span>
          </button>
        </div>
        <p>
          <component :is="part.strong ? 'strong' : 'span'" v-for="(part, i) in parts(page.install.then)" :key="i">{{ part.value }}</component>
        </p>
      </section>
    </header>

    <Shot :wide="consoleImage" :phone="consolePhone" :alt="page.imageAlt" :width="2880" :height="1760" first />

    <section class="part" aria-labelledby="rollback">
      <div class="title">
        <h2 id="rollback">{{ page.rollback.title }}</h2>
        <p>{{ page.rollback.text }}</p>
      </div>
      <div class="pane deploy">
        <p class="deploy-head">
          <strong>{{ page.rollback.service }}</strong>
          <code>{{ page.rollback.version }}</code>
          <span class="badge"><StateShape state="look" />{{ page.rollback.badge }}</span>
        </p>
        <ol>
          <li v-for="step in page.rollback.steps" :key="step.title" :class="step.state">
            <h3><StateShape :state="step.state" />{{ step.title }}</h3>
            <p>{{ step.text }}</p>
          </li>
        </ol>
        <p class="serving"><StateShape state="live" />{{ page.rollback.serving }}</p>
      </div>
      <Shot :wide="rolledImage" :phone="rolledPhone" :alt="page.rollback.imageAlt" :width="2880" :height="1320" />
    </section>

    <section class="part" aria-labelledby="monitoring">
      <div class="title">
        <h2 id="monitoring">{{ page.monitoring.title }}</h2>
        <p>{{ page.monitoring.text }}</p>
      </div>
      <Shot :wide="monitoringImage" :phone="monitoringPhone" :alt="page.monitoring.imageAlt" :width="3200" :height="2000" />
    </section>

    <section class="part" aria-labelledby="features">
      <h2 id="features">{{ page.features.title }}</h2>
      <dl class="features">
        <div v-for="row in page.features.rows" :key="row.title">
          <dt><a :href="withBase(row.link)">{{ row.title }}</a></dt>
          <dd>{{ row.text }}</dd>
        </div>
      </dl>
    </section>

    <section class="part halves" aria-labelledby="file">
      <div>
        <h2 id="file">{{ page.file.title }}</h2>
        <p>{{ page.file.text }}</p>
        <p><a :href="withBase(page.file.link)">{{ page.file.linkText }}</a></p>
      </div>
      <pre class="pane" tabindex="0" aria-labelledby="file"><code>{{ page.file.code.trimEnd() }}</code></pre>
    </section>

    <section class="part halves" aria-labelledby="limits">
      <div>
        <h2 id="limits">{{ page.limits.title }}</h2>
        <p>{{ page.limits.text }}</p>
        <p><a :href="withBase(page.limits.link)">{{ page.limits.linkText }}</a></p>
      </div>
      <ul>
        <li v-for="item in page.limits.items" :key="item">{{ item }}</li>
      </ul>
    </section>

    <section class="part" aria-labelledby="tasks">
      <h2 id="tasks">{{ page.tasksTitle }}</h2>
      <!-- Each answer follows its button, so it opens under it on a phone; on a wide screen it is the pane on the right. -->
      <div class="pane tasks" :style="{ '--rows': tasks.length }">
        <template v-for="(task, i) in tasks" :key="task.title">
          <button type="button" class="task" :aria-expanded="picked === i" :aria-controls="`task-${i}`" @click="picked = i">
            <span>{{ task.title }}</span>
            <span class="where">{{ task.where }}</span>
          </button>
          <div :id="`task-${i}`" class="answer" :hidden="picked !== i">
            <h3>{{ task.title }}</h3>
            <ol>
              <li v-for="step in task.steps" :key="step">
                <component :is="part.strong ? 'strong' : 'span'" v-for="(part, j) in parts(step)" :key="j">{{ part.value }}</component>
              </li>
            </ol>
            <pre v-if="task.code" tabindex="0"><code>{{ task.code.trimEnd() }}</code></pre>
            <p v-if="task.note" class="note">{{ task.note }}</p>
            <a :href="withBase(task.link)">{{ task.linkText }}</a>
          </div>
        </template>
      </div>
    </section>

    <nav aria-labelledby="pages">
      <h2 id="pages">{{ page.pagesTitle }}</h2>
      <dl class="pages">
        <div v-for="group in groups" :key="group.text">
          <dt>{{ group.text }}</dt>
          <dd>
            <a v-for="item in group.items" :key="item.link" :href="withBase(item.link)">{{ item.text }}</a>
          </dd>
        </div>
      </dl>
    </nav>
  </div>

  <footer class="line">
    <span>MIT license</span>
    <a href="https://github.com/0x2u/keelson/releases">Releases</a>
    <a href="https://github.com/0x2u/keelson/blob/main/CHANGELOG.md">Changelog</a>
    <a href="https://github.com/0x2u/keelson/issues">Report a problem</a>
  </footer>
</template>

<style scoped>
.home {
  max-width: 1328px;
  margin: 0 auto;
  padding: 56px 24px 72px;
  color: var(--k-fg);
  font-size: 15px;
  line-height: 1.55;
}

h1 {
  max-width: 10em;
  font-size: clamp(38px, 5.2vw, 72px);
  font-weight: 600;
  line-height: 1.04;
  letter-spacing: -0.03em;
  text-wrap: balance;
}
h2 {
  font-size: clamp(26px, 3vw, 40px);
  font-weight: 600;
  line-height: 1.12;
  letter-spacing: -0.02em;
  text-wrap: balance;
}
strong {
  font-weight: 600;
  color: var(--k-fg);
}
a {
  color: var(--k-accent-text);
}
a:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}
a:focus-visible,
button:focus-visible,
pre:focus-visible {
  outline: 2px solid var(--k-accent);
  outline-offset: 2px;
}

.pane {
  border-radius: 5px;
  background: var(--k-surface);
  box-shadow: 0 0 0 1px var(--k-line);
}

.key {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 36px;
  padding: 0 14px;
  border-radius: 4px;
  background: var(--k-raised);
  box-shadow: var(--k-key);
  color: var(--k-fg);
  font-size: 14px;
  font-weight: 500;
  white-space: nowrap;
}
.key:hover {
  background: var(--k-raised-strong);
  text-decoration: none;
}
.key:active {
  transform: translateY(1px);
}
.key.main {
  background: var(--k-fg);
  color: var(--k-canvas);
}
.key.main:hover {
  background: color-mix(in srgb, var(--k-fg) 88%, var(--k-canvas));
}

.intro {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 32px 48px;
  align-items: end;
}
.lead {
  max-width: 32em;
  margin-top: 16px;
  color: var(--k-muted);
  font-size: 18px;
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 24px;
}

.install {
  padding: 16px;
  color: var(--k-muted);
  font-size: 14px;
}
.install h2 {
  color: var(--k-fg);
  font-size: 15px;
  line-height: 1.4;
  letter-spacing: 0;
}
.command {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0;
  padding: 6px 6px 6px 12px;
  border-radius: 4px;
  background: var(--k-term);
  box-shadow: inset 0 0 0 1px var(--k-line);
}
.command code {
  flex: 1;
  min-width: 0;
  color: var(--k-fg);
  font-size: 13px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.pipe {
  white-space: nowrap;
}
.command .key {
  height: 30px;
  min-width: 68px;
  padding: 0 10px;
  font-size: 13px;
}

.part {
  margin-top: 128px;
}
.title,
.halves {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 16px 48px;
}
.title p,
.halves p {
  max-width: 34em;
  color: var(--k-muted);
  font-size: 17px;
}
.halves p {
  margin-top: 16px;
}

.deploy {
  margin-top: 40px;
  overflow: hidden;
}
.deploy-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
  padding: 12px 16px;
}
.deploy code {
  color: var(--k-muted);
  font-size: 13px;
}
.badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 1px 8px;
  border-radius: 2px;
  background: color-mix(in srgb, var(--k-warning) 14%, transparent);
  color: var(--vp-c-warning-1);
  font-size: 13px;
  font-weight: 500;
}
.deploy ol {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border-block: 1px solid var(--k-line);
}
.deploy li {
  padding: 20px 16px 24px;
  color: var(--k-muted);
}
.deploy li + li {
  border-left: 1px solid var(--k-line);
}
.deploy h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 4px;
  color: var(--k-fg);
  font-size: 16px;
  font-weight: 600;
}
.deploy .none h3 {
  color: var(--k-faint);
}
.deploy .down {
  background: color-mix(in srgb, var(--k-danger) 13%, transparent);
  color: var(--vp-c-danger-1);
}
.serving {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 12px 16px;
  background: color-mix(in srgb, var(--k-success) 13%, transparent);
  color: var(--vp-c-success-1);
  font-weight: 500;
}

.features {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0 48px;
  margin-top: 32px;
}
.features > div {
  padding: 18px 0 28px;
  border-top: 1px solid var(--k-line-strong);
}
.features dt {
  font-size: 17px;
  font-weight: 600;
}
.features dt a {
  color: var(--k-fg);
}
.features dd {
  margin: 6px 0 0;
  color: var(--k-muted);
}

.halves pre {
  padding: 16px 20px;
  background: var(--k-term);
  font-size: 13px;
  line-height: 1.65;
  overflow-x: auto;
}
.halves li {
  padding: 14px 0;
  border-top: 1px solid var(--k-line-strong);
  font-size: 17px;
}

#tasks {
  margin-bottom: 32px;
}
nav h2 {
  margin: 128px 0 32px;
}

.tasks {
  display: grid;
  grid-template-columns: minmax(0, 5fr) minmax(0, 7fr);
  /* The last row takes what a tall answer adds, so the list never stretches. */
  grid-template-rows: repeat(var(--rows), auto) 1fr;
  overflow: hidden;
}
.task {
  grid-column: 1;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  padding: 11px 16px;
  border-bottom: 1px solid var(--k-line);
  text-align: left;
  font-weight: 500;
}
.task:hover {
  background: var(--k-raised);
}
.task:focus-visible {
  outline-offset: -2px;
}
.task[aria-expanded='true'] {
  background: var(--k-accent-soft);
  box-shadow: inset 3px 0 0 var(--k-accent);
}
.where {
  flex: none;
  color: var(--k-faint);
  font-size: 13px;
  font-weight: 400;
  font-stretch: 85%;
}
.answer {
  grid-column: 2;
  grid-row: 1 / -1;
  min-height: 372px;
  padding: 20px 24px 24px;
  border-left: 1px solid var(--k-line);
}
.answer[hidden] {
  display: none;
}
.answer h3 {
  font-size: 16px;
  font-weight: 600;
}
.answer ol {
  margin: 12px 0 16px;
  padding-left: 1.5em;
  list-style: decimal;
  color: var(--k-muted);
}
.answer li {
  padding-left: 4px;
}
.answer li::marker {
  color: var(--k-faint);
  font-variant-numeric: tabular-nums;
}
.answer li + li {
  margin-top: 6px;
}
.answer pre {
  margin-bottom: 16px;
  padding: 12px 14px;
  border-radius: 4px;
  background: var(--k-term);
  box-shadow: inset 0 0 0 1px var(--k-line);
  font-size: 13px;
  line-height: 1.6;
  overflow-x: auto;
}
.note {
  margin-bottom: 16px;
  color: var(--k-muted);
}

.pages > div {
  display: grid;
  grid-template-columns: 180px minmax(0, 1fr);
  gap: 8px 24px;
  padding: 14px 0;
  border-top: 1px solid var(--k-line);
}
.pages dt {
  font-weight: 600;
}
.pages dd {
  display: grid;
  margin: 0;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 6px 24px;
}
.pages a {
  color: var(--k-muted);
}
.pages a:hover {
  color: var(--k-fg);
}

.line {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 24px;
  padding: 10px 24px;
  border-top: 1px solid var(--k-line);
  background: var(--k-chassis);
  color: var(--k-faint);
  font-size: 13px;
}
.line a {
  color: var(--k-muted);
}
.line a:hover {
  color: var(--k-fg);
}

@media (max-width: 900px) {
  .home {
    padding-top: 36px;
  }
  .lead {
    font-size: 17px;
  }
  .intro,
  .title,
  .halves {
    grid-template-columns: minmax(0, 1fr);
  }
  .halves {
    gap: 28px;
  }
  .features {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 32px;
  }
  .part {
    margin-top: 96px;
  }
  nav h2 {
    margin: 96px 0 24px;
  }
  .tasks {
    display: block;
  }
  .task {
    width: 100%;
  }
  .answer {
    min-height: 0;
    padding: 16px 16px 20px;
    border-left: 0;
    border-bottom: 1px solid var(--k-line);
  }
  .answer h3 {
    display: none;
  }
  .answer ol {
    margin-top: 0;
  }
}
@media (max-width: 600px) {
  .home {
    padding-inline: 16px;
  }
  .features,
  .deploy ol {
    grid-template-columns: minmax(0, 1fr);
  }
  .features > div {
    padding: 14px 0 18px;
  }
  .deploy li {
    padding: 14px 16px;
  }
  .deploy li + li {
    border-top: 1px solid var(--k-line);
    border-left: 0;
  }
  .pages > div {
    grid-template-columns: minmax(0, 1fr);
  }
  .pages dd {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0 16px;
  }
  .pages a {
    padding: 7px 0;
    line-height: 1.35;
  }
  .line {
    padding-inline: 16px;
  }
}
</style>
