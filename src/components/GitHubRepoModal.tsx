import React, { useState } from 'react';
import { GitBranch, Loader2, X } from 'lucide-react';

interface GitHubRepoModalProps {
  open: boolean;
  onClose: () => void;
  onLoadRepo: (slug: string) => Promise<void>;
}

const SUGGESTED_GITHUB_REPOS = [
  { slug: 'colinhacks/zod', note: 'TypeScript schema validation' },
  { slug: 'honojs/hono', note: 'Ultrafast TypeScript web framework' },
  { slug: 'pmndrs/zustand', note: 'Lightweight React state management' },
];

export const GitHubRepoModal: React.FC<GitHubRepoModalProps> = ({ open, onClose, onLoadRepo }) => {
  const [slug, setSlug] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!slug.trim() || loading) return;
    setLoading(true);
    setError(null);
    try {
      await onLoadRepo(slug.trim());
      setSlug('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load repository.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-[1px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="github-modal-title"
    >
      <div className="w-full max-w-lg bg-white border border-slate-200 rounded-xl shadow-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <GitBranch className="w-4 h-4 text-blue-600" />
            <h2 id="github-modal-title" className="text-base font-semibold text-slate-900">
              Load Public GitHub Repository
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-5">
          <div>
            <label htmlFor="repo-slug" className="block text-sm font-medium text-slate-700 mb-1.5">
              Repository (owner/repo or GitHub URL)
            </label>
            <input
              id="repo-slug"
              type="text"
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="e.g. colinhacks/zod"
              className="w-full px-3.5 py-2.5 text-sm font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              autoFocus
            />
            <p className="text-xs text-slate-500 mt-1.5">
              Indexes up to 18 TypeScript, JavaScript, Markdown, and log files into AST-aware and fixed-size chunks.
            </p>
          </div>

          <div>
            <p className="text-xs font-medium text-slate-500 mb-2">Quick examples</p>
            <div className="grid grid-cols-1 gap-1.5">
              {SUGGESTED_GITHUB_REPOS.map((item) => (
                <button
                  key={item.slug}
                  type="button"
                  onClick={() => setSlug(item.slug)}
                  className="flex items-center justify-between px-3 py-2 text-left text-xs border border-slate-200 rounded-lg hover:bg-slate-50 hover:border-slate-300 transition-colors cursor-pointer"
                >
                  <span className="font-mono font-medium text-slate-800">{item.slug}</span>
                  <span className="text-slate-500">{item.note}</span>
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!slug.trim() || loading}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {loading ? 'Indexing AST...' : 'Index Repository'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
