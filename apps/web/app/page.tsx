import {
  ArrowRight,
  BookOpen,
  GitPullRequest,
  Layers3,
  MessageSquare,
  ShieldCheck,
} from "lucide-react";
import Link from "next/link";
import { Brand } from "../components/ui";

export default function Home() {
  return (
    <div className="landing">
      <header className="landing-header">
        <Brand />
        <nav>
          <a href="#workflow">Workflow</a>
          <a href="#ai">AI roadmap</a>
          <Link href="/login">Sign in</Link>
          <Link href="/register" className="button primary">
            Get started <ArrowRight size={15} />
          </Link>
        </nav>
      </header>
      <main>
        <section className="hero">
          <div>
            <p className="eyebrow">
              <GitPullRequest size={17} /> Code review workspace
            </p>
            <h1>
              Review code.
              <br />
              Keep the context.
            </h1>
            <p className="hero-copy">
              Open a shared review session, track every revision, and discuss
              the lines that matter.
            </p>
            <div className="actions">
              <Link className="button primary" href="/register">
                Create account <ArrowRight size={17} />
              </Link>
              <Link className="button" href="/dashboard">
                Open dashboard
              </Link>
            </div>
          </div>
          <div className="hero-panel" aria-label="Review workflow overview">
            <div className="hero-panel-head">
              <span>
                <Layers3 size={16} /> Review workspace
              </span>
              <span className="muted">DevColab</span>
            </div>
            <div className="hero-panel-body">
              <div>
                <GitPullRequest />
                <span>
                  <strong>Organize a review</strong>
                  <small>Sessions, files and participants</small>
                </span>
              </div>
              <div>
                <BookOpen />
                <span>
                  <strong>Compare revisions</strong>
                  <small>Immutable snapshots and source diffs</small>
                </span>
              </div>
              <div>
                <MessageSquare />
                <span>
                  <strong>Discuss the exact lines</strong>
                  <small>Comments anchored to source</small>
                </span>
              </div>
            </div>
          </div>
        </section>
        <section id="workflow" className="landing-section">
          <h2>A focused review workflow</h2>
          <div className="feature-grid">
            <article>
              <Layers3 />
              <h3>Set up a session</h3>
              <p>
                Add source files and invite registered users as reviewers or
                viewers.
              </p>
            </article>
            <article>
              <GitPullRequest />
              <h3>Inspect each change</h3>
              <p>
                Work in Monaco, save immutable revisions, and compare changes
                side by side.
              </p>
            </article>
            <article>
              <MessageSquare />
              <h3>Resolve with context</h3>
              <p>
                Attach a discussion to a line range and return to the exact
                reviewed revision.
              </p>
            </article>
          </div>
        </section>
        <section id="ai" className="landing-section">
          <h2>AI review roadmap</h2>
          <p>
            Stored review results are available to inspect. Running new AI
            reviews and live editing are planned.
          </p>
          <div className="tags">
            {[
              "Bug detection",
              "Security analysis",
              "Code quality",
              "Test generation",
            ].map((x) => (
              <span key={x}>
                <ShieldCheck size={15} />
                {x}
              </span>
            ))}
          </div>
        </section>
      </main>
      <footer className="landing-footer">
        <Brand />
        <Link href="/login">Sign in</Link>
        <Link href="/dashboard">Dashboard</Link>
      </footer>
    </div>
  );
}
