import { useCallback, useEffect, useState } from 'react';
import { api } from './api/client.js';
import { ProjectSetup } from './components/ProjectSetup.jsx';
import { ProjectSettings } from './components/ProjectSettings.jsx';
import { CapturesList } from './components/CapturesList.jsx';
import { CaptureDetail } from './components/CaptureDetail.jsx';
import { ReplayComparison } from './components/ReplayComparison.jsx';

export function App() {
  const [projects, setProjects] = useState([]);
  const [selectedProject, setSelectedProject] = useState(null);
  const [loadingProjects, setLoadingProjects] = useState(true);
  const [projectsError, setProjectsError] = useState('');

  const [view, setView] = useState('projects'); // projects | settings | captures | capture | replay
  const [selectedCaptureId, setSelectedCaptureId] = useState(null);
  const [selectedReplayId, setSelectedReplayId] = useState(null);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      const saved = localStorage.getItem('rw_theme');
      if (saved === 'dark' || saved === 'light') return saved;
      return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem('rw_theme', theme);
    } catch {
      // ignore storage errors
    }
  }, [theme]);

  function toggleTheme() {
    setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'));
  }

  const loadProjects = useCallback(async () => {
    setLoadingProjects(true);
    setProjectsError('');
    try {
      const res = await api.listProjects();
      setProjects(res.items);
      setSelectedProject((prev) => {
        if (prev) {
          const found = res.items.find((p) => p.id === prev.id);
          if (found) return found;
        }
        return res.items[0] || null;
      });
    } catch (err) {
      setProjectsError(err.message);
    } finally {
      setLoadingProjects(false);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  function navigate(nextView) {
    setView(nextView);
    setMobileNavOpen(false);
  }

  return (
    <div>
      <header className="mobile-bar">
        <strong>ReplayWorkbench</strong>
        <div className="row" style={{ gap: 8 }}>
          <button
            type="button"
            className="theme-btn"
            aria-label="Toggle color theme"
            onClick={toggleTheme}
          >
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
          <button
            type="button"
            className="btn"
            aria-expanded={mobileNavOpen}
            onClick={() => setMobileNavOpen((o) => !o)}
          >
            {mobileNavOpen ? 'Close Menu' : 'Menu'}
          </button>
        </div>
      </header>

      <div className="layout">
        <aside className={`sidebar ${mobileNavOpen ? 'open' : ''}`} aria-label="Primary navigation">
          <div className="brand">
            <div>
              <span className="brand-title">ReplayWorkbench</span>
              <span className="brand-sub">Local API Capture &amp; Replay</span>
            </div>
            <button
              type="button"
              className="theme-btn"
              aria-label="Toggle color theme"
              onClick={toggleTheme}
            >
              {theme === 'dark' ? 'Light' : 'Dark'}
            </button>
          </div>

          {projects.length > 0 && (
            <div className="field" style={{ flex: '0 0 auto' }}>
              <label htmlFor="rail-project">Active Project</label>
              <select
                id="rail-project"
                value={selectedProject?.id || ''}
                onChange={(e) => {
                  const found = projects.find((p) => p.id === e.target.value);
                  if (found) {
                    setSelectedProject(found);
                    setSelectedCaptureId(null);
                    setSelectedReplayId(null);
                  }
                }}
              >
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <nav>
            <ul className="nav-list">
              <li>
                <button
                  type="button"
                  className="nav-btn"
                  aria-current={view === 'projects' ? 'page' : undefined}
                  onClick={() => navigate('projects')}
                >
                  Projects &amp; Setup
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="nav-btn"
                  disabled={!selectedProject}
                  aria-current={view === 'captures' || view === 'capture' ? 'page' : undefined}
                  onClick={() => navigate('captures')}
                >
                  Captures
                </button>
              </li>
              <li>
                <button
                  type="button"
                  className="nav-btn"
                  disabled={!selectedProject}
                  aria-current={view === 'settings' ? 'page' : undefined}
                  onClick={() => navigate('settings')}
                >
                  Project Settings
                </button>
              </li>
            </ul>
          </nav>

          <div className="muted" style={{ marginTop: 'auto' }}>
            Local-only single-user mode (127.0.0.1).
          </div>
        </aside>

        <main className="main">
          {view === 'projects' && (
            <ProjectSetup
              projects={projects}
              loading={loadingProjects}
              error={projectsError}
              selectedProject={selectedProject}
              onReload={loadProjects}
              onSelectProject={(p) => setSelectedProject(p)}
              onOpenCaptures={() => navigate('captures')}
            />
          )}

          {view === 'settings' && selectedProject && (
            <ProjectSettings project={selectedProject} onProjectUpdated={loadProjects} />
          )}

          {view === 'captures' && selectedProject && (
            <CapturesList
              project={selectedProject}
              onOpenCapture={(id) => {
                setSelectedCaptureId(id);
                navigate('capture');
              }}
            />
          )}

          {view === 'capture' && selectedProject && selectedCaptureId && (
            <CaptureDetail
              captureId={selectedCaptureId}
              projectId={selectedProject.id}
              onBack={() => navigate('captures')}
              onDeleted={() => {
                setSelectedCaptureId(null);
                navigate('captures');
              }}
              onOpenReplay={(rid) => {
                setSelectedReplayId(rid);
                navigate('replay');
              }}
            />
          )}

          {view === 'replay' && selectedReplayId && (
            <ReplayComparison
              replayId={selectedReplayId}
              onBackToCapture={() => navigate('capture')}
              onOpenReplay={(rid) => setSelectedReplayId(rid)}
            />
          )}
        </main>
      </div>
    </div>
  );
}
