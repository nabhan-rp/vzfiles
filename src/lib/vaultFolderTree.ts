export interface VaultFolderTreeNode {
  name: string;
  path: string;
  depth: number;
  isDefault: boolean;
  isCustom: boolean;
  isFromHistory: boolean;
  children: VaultFolderTreeNode[];
}

export interface BuiltVaultFolderTree {
  roots: VaultFolderTreeNode[];
  /** Sorted unique non-empty normalized folder paths for this single profile */
  allFolderPaths: string[];
  /** Map from parent path ("" for Root) to immediate child folder nodes */
  directChildrenByPath: Record<string, VaultFolderTreeNode[]>;
  /** Exact normalized default path for this profile, or "" */
  normalizedDefaultPath: string;
}

export function normalizeVaultFolderPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '';
  const cleaned = raw
    .replace(/\\/g, '/')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .replace(/\/{2,}/g, '/');

  if (!cleaned || cleaned.length > 255) return '';
  const segments = cleaned.split('/').map((seg) => seg.trim());
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return '';
  }
  return segments.join('/');
}

export function expandAncestorPaths(normalizedPath: string): string[] {
  const clean = normalizeVaultFolderPath(normalizedPath);
  if (!clean) return [];
  const parts = clean.split('/');
  const out: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    out.push(parts.slice(0, i + 1).join('/'));
  }
  return out;
}

export function getParentFolderPath(normalizedPath: string): string {
  const clean = normalizeVaultFolderPath(normalizedPath);
  if (!clean || !clean.includes('/')) return '';
  return clean.slice(0, clean.lastIndexOf('/'));
}

export function buildVaultFolderTree(input: {
  defaultPath?: string | null;
  customPaths: string[];
  historyPaths: string[];
}): BuiltVaultFolderTree {
  const normalizedDefaultPath = normalizeVaultFolderPath(input.defaultPath);
  const customExactSet = new Set(input.customPaths.map(normalizeVaultFolderPath).filter(Boolean));
  const historyExactSet = new Set(input.historyPaths.map(normalizeVaultFolderPath).filter(Boolean));

  const nodeMap = new Map<string, VaultFolderTreeNode>();

  const registerPathWithAncestors = (
    rawPath: string,
    source: 'default' | 'custom' | 'history'
  ) => {
    const ancestors = expandAncestorPaths(rawPath);
    for (let i = 0; i < ancestors.length; i++) {
      const fullPath = ancestors[i];
      const name = fullPath.includes('/')
        ? fullPath.slice(fullPath.lastIndexOf('/') + 1)
        : fullPath;
      const existing = nodeMap.get(fullPath);
      if (existing) {
        if (source === 'default' && fullPath === normalizedDefaultPath) {
          existing.isDefault = true;
        }
        if (source === 'custom' && customExactSet.has(fullPath)) {
          existing.isCustom = true;
        }
        if (source === 'history' && historyExactSet.has(fullPath)) {
          existing.isFromHistory = true;
        }
      } else {
        nodeMap.set(fullPath, {
          name,
          path: fullPath,
          depth: i,
          isDefault: source === 'default' && fullPath === normalizedDefaultPath,
          isCustom: source === 'custom' && customExactSet.has(fullPath),
          isFromHistory: source === 'history' && historyExactSet.has(fullPath),
          children: [],
        });
      }
    }
  };

  if (normalizedDefaultPath) {
    registerPathWithAncestors(normalizedDefaultPath, 'default');
  }
  for (const p of customExactSet) {
    registerPathWithAncestors(p, 'custom');
  }
  for (const p of historyExactSet) {
    registerPathWithAncestors(p, 'history');
  }

  const roots: VaultFolderTreeNode[] = [];
  const directChildrenByPath: Record<string, VaultFolderTreeNode[]> = { '': [] };

  for (const node of nodeMap.values()) {
    const parentPath = getParentFolderPath(node.path);
    if (!parentPath) {
      roots.push(node);
      directChildrenByPath[''].push(node);
    } else {
      const parentNode = nodeMap.get(parentPath);
      if (parentNode) {
        parentNode.children.push(node);
        if (!directChildrenByPath[parentPath]) {
          directChildrenByPath[parentPath] = [];
        }
        directChildrenByPath[parentPath].push(node);
      }
    }
  }

  const sortNodes = (nodes: VaultFolderTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
    for (const node of nodes) {
      sortNodes(node.children);
    }
  };

  sortNodes(roots);
  for (const list of Object.values(directChildrenByPath)) {
    list.sort((a, b) => {
      if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    });
  }

  const allFolderPaths = Array.from(nodeMap.keys()).sort((a, b) =>
    a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  );

  return {
    roots,
    allFolderPaths,
    directChildrenByPath,
    normalizedDefaultPath,
  };
}
