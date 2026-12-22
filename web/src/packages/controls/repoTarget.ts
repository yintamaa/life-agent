// Keep the accepted destination independent of option order and polling metadata.
type Source = { repo: string; paused: boolean; mode: string; agent: string };
export type RepoTarget = { repo: string; mode: string; agent: string; warning?: string };

type Translate = (message: string, repo?: string) => string;
const original: Translate = (message, repo) => message.replace("{0}", () => repo ?? "");

export function chooseRepo(sources: Source[], filter: string, translate: Translate = original): RepoTarget {
  const repo = filter || (sources.length === 1 ? sources[0].repo : "");
  const source = sources.find(item => item.repo === repo && !item.paused);
  if (!source) return {
    repo: "", mode: "", agent: "",
    get warning() {
      return repo ? translate("{0} 已暂停或不可用，请重新选择仓库。", repo) : translate("请选择仓库并确认处理策略。");
    },
  };
  return { repo, mode: source.mode, agent: source.agent };
}

export function checkRepo(target: RepoTarget, sources: Source[], translate: Translate = original): RepoTarget {
  if (!target.repo) return target;
  const current = chooseRepo(sources, target.repo, translate);
  if (!current.repo) return current;
  if (current.mode !== target.mode || current.agent !== target.agent) {
    return {
      repo: "", mode: "", agent: "",
      get warning() { return translate("{0} 的处理策略或执行预设已变更，请重新选择仓库。", target.repo); },
    };
  }
  return target;
}
