// SPDX-FileCopyrightText: 2026 Zhuocheng-Lang
// SPDX-License-Identifier: MPL-2.0

// Compatibility barrel for the 0.1.x core imports. New code imports the owning module directly.
export { agentDir, normalizePath, resolveIdentity, type Identity } from '../domain/identity.ts';
export { TEXT_CAP, fit } from '../pi/text.ts';
export { changeTermCounts, migrateTermCounts, openIndex } from '../storage/sqlite.ts';
export { tokenize } from '../search/tokenize.ts';
export { candidates, matchingRows, queryTokens, scoreCandidate, type CandidateRow, type QueryToken } from '../search/retrieve.ts';
