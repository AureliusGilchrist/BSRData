// Package charstore is the single source of truth for where per-character JSON
// lives on disk and how the character index is built.
//
// Layout: one flat folder, one file per character, named by its slug:
//
//	BSRData/Characters/!index.json          <- generated, see WriteIndex
//	BSRData/Characters/ichigo-bankai.json
//	BSRData/Characters/ichigo-ts.json
//
// Both the scraper and the curator go through this package so the two can't
// drift apart on where files live or which ones count as characters.
package charstore

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
)

// DirName is the character folder, relative to the BSRData root.
const DirName = "Characters"

// IndexName is the generated manifest inside DirName.
const IndexName = "!index.json"

// slugRe mirrors the validation the web app re-applies at runtime before a
// slug reaches a URL (Web/Source/Lib/Data.ts `safeSegment`). Enforcing it here
// means a filename can never widen into a path traversal on the client.
var slugRe = regexp.MustCompile(`^[a-z0-9]+(?:-[a-z0-9]+)*$`)

// ValidSlug reports whether a slug is safe to use as a path segment.
func ValidSlug(slug string) bool { return slugRe.MatchString(slug) }

// Entry is one row of the generated Characters/!index.json. `Path` is the
// index-relative location of the full record ("ichigo-ts.json") — the web
// app fetches it verbatim rather than guessing a year.
//
// There is no tier: tiers live in Data/TierList.json, not in character files.
type Entry struct {
	Slug        string `json:"slug"`
	Path        string `json:"path"`
	Year        int    `json:"year,omitempty"`
	Name        string `json:"name,omitempty"`
	Role        string `json:"role,omitempty"`
	DamageType  string `json:"damageType,omitempty"`
	Rarity      string `json:"rarity,omitempty"`
	Art         string `json:"art,omitempty"`
	ReleaseDate string `json:"releaseDate,omitempty"`
}

// Dir returns the Characters folder for a BSRData root.
func Dir(root string) string { return filepath.Join(root, DirName) }

// ReleaseYear pulls the four-digit year out of a release date as the scraper
// writes it ("21 Nov 2025"). Returns "" when there is no year to find, which
// callers treat as "leave the file where it is".
func ReleaseYear(releaseDate string) string {
	m := regexp.MustCompile(`\d{4}`).FindString(releaseDate)
	return m
}

// PathFor returns where a character's file lives.
func PathFor(root, slug string) string { return filepath.Join(Dir(root), slug+".json") }

// Find resolves a slug to its on-disk path. Returns "" (and no error) when the
// character has no file yet.
func Find(root, slug string) (string, error) {
	if !ValidSlug(slug) {
		return "", fmt.Errorf("charstore: unsafe slug %q", slug)
	}
	p := PathFor(root, slug)
	if _, err := os.Stat(p); err == nil {
		return p, nil
	}
	return "", nil
}

// Load reads a character's JSON as a loose map, along with the path it came
// from. A character with no file yet yields an empty (non-nil) map and "" —
// callers build the document up from there and hand it to Save.
func Load(root, slug string) (map[string]any, string) {
	doc := map[string]any{}
	path, err := Find(root, slug)
	if err != nil || path == "" {
		return doc, ""
	}
	if raw, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(raw, &doc)
	}
	return doc, path
}

// Save writes a character document to Characters/<slug>.json.
func Save(root, slug string, doc map[string]any) error {
	if !ValidSlug(slug) {
		return fmt.Errorf("charstore: unsafe slug %q", slug)
	}
	return write(PathFor(root, slug), doc)
}

// keyOrder is the order a character file's top-level keys are written in, so a
// file opens with who the character is. Keys not listed follow, alphabetically.
var keyOrder = []string{
	"slug", "name", "role", "damageType", "rarity", "color", "affiliation", "releaseDate", "limited",
	"art", "assets", "stats", "weaponStats", "skills", "corePassives", "boundaries",
	"recommendedStopBoundary", "recommendedStopBoundaryF2P", "recommendedStopBoundaryP2W",
	"bondPriority", "bestStamp", "builds", "stamps", "perfectStamps", "tips", "rationale", "note",
	"source", "wikiSource", "_spanishSource", "_spanishText", "_englishPending", "_englishSource",
}

func write(path string, doc map[string]any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	keys := make([]string, 0, len(doc))
	listed := map[string]bool{}
	for _, k := range keyOrder {
		listed[k] = true
		if _, ok := doc[k]; ok {
			keys = append(keys, k)
		}
	}
	var rest []string
	for k := range doc {
		if !listed[k] {
			rest = append(rest, k)
		}
	}
	sort.Strings(rest)
	keys = append(keys, rest...)

	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false)
	enc.SetIndent("  ", "  ")
	out.WriteString("{")
	for i, k := range keys {
		if i > 0 {
			out.WriteString(",")
		}
		out.WriteString("\n  ")
		name, err := json.Marshal(k)
		if err != nil {
			return err
		}
		out.Write(name)
		out.WriteString(": ")
		if err := enc.Encode(doc[k]); err != nil {
			return err
		}
		out.Truncate(out.Len() - 1) // the newline Encode adds
	}
	if len(keys) > 0 {
		out.WriteString("\n")
	}
	out.WriteString("}\n")
	return os.WriteFile(path, out.Bytes(), 0o644)
}

// Slugs returns the set of characters that already have a file.
func Slugs(root string) map[string]bool {
	out := map[string]bool{}
	_ = walk(root, func(slug, _ string) error {
		out[slug] = true
		return nil
	})
	return out
}

// walk visits every character file as (slug, absolute path).
func walk(root string, fn func(slug, path string) error) error {
	ents, err := os.ReadDir(Dir(root))
	if err != nil {
		return err
	}
	for _, e := range ents {
		name := e.Name()
		if e.IsDir() || filepath.Ext(name) != ".json" || name == IndexName {
			continue
		}
		slug := strings.TrimSuffix(name, ".json")
		if !ValidSlug(slug) {
			return fmt.Errorf("charstore: %s: filename must be kebab-case [a-z0-9-]", name)
		}
		if err := fn(slug, filepath.Join(Dir(root), name)); err != nil {
			return err
		}
	}
	return nil
}

// BuildIndex reads every character file and returns the index rows.
//
// `prev` (an index loaded from a previous run, keyed by slug) is used as a
// fallback for any file that fails to parse: hand edits have shipped broken
// JSON more than once, and serving a slightly stale row beats making the
// character vanish from the site entirely. `onWarn` reports each such case.
func BuildIndex(root string, prev map[string]Entry, onWarn func(string)) ([]Entry, error) {
	if onWarn == nil {
		onWarn = func(string) {}
	}
	entries := []Entry{}
	err := walk(root, func(slug, path string) error {
		rel := filepath.ToSlash(mustRel(Dir(root), path))

		keepPrev := func(reason string) {
			if e, ok := prev[slug]; ok {
				onWarn(fmt.Sprintf("%s: %s — keeping previous index entry", rel, reason))
				e.Path = rel // the file moved even if we can't read it
				entries = append(entries, e)
				return
			}
			onWarn(fmt.Sprintf("%s: %s — no previous entry, character will be MISSING from the index", rel, reason))
		}

		raw, err := os.ReadFile(path)
		if err != nil {
			keepPrev("unreadable: " + err.Error())
			return nil
		}
		var d map[string]any
		if err := json.Unmarshal(raw, &d); err != nil {
			keepPrev("invalid JSON: " + err.Error())
			return nil
		}
		get := func(k string) string {
			if v, ok := d[k].(string); ok {
				return v
			}
			return ""
		}
		e := Entry{
			Slug:        get("slug"),
			Path:        rel,
			Year:        releaseYear(get("releaseDate")),
			Name:        get("name"),
			Role:        get("role"),
			DamageType:  get("damageType"),
			Rarity:      get("rarity"),
			Art:         get("art"),
			ReleaseDate: get("releaseDate"),
		}
		if e.Slug == "" {
			e.Slug = slug
		}
		if e.Slug != slug {
			return fmt.Errorf("charstore: %s declares slug %q — it must match the filename", rel, e.Slug)
		}
		entries = append(entries, e)
		return nil
	})
	if err != nil {
		return nil, err
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Slug < entries[j].Slug })
	return entries, nil
}

// releaseYear pulls the four-digit year out of a release date ("21 Nov 2025"),
// or 0 when there is none.
func releaseYear(releaseDate string) int {
	year := 0
	fmt.Sscanf(yearRe.FindString(releaseDate), "%d", &year)
	return year
}

var yearRe = regexp.MustCompile(`\d{4}`)

// LoadIndex reads the existing Characters/!index.json keyed by slug. A missing
// or unreadable index is not an error — it just yields an empty map.
func LoadIndex(root string) map[string]Entry {
	out := map[string]Entry{}
	raw, err := os.ReadFile(filepath.Join(Dir(root), IndexName))
	if err != nil {
		return out
	}
	var entries []Entry
	if err := json.Unmarshal(raw, &entries); err != nil {
		return out
	}
	for _, e := range entries {
		out[e.Slug] = e
	}
	return out
}

// WriteIndex regenerates Characters/!index.json from the per-character files.
func WriteIndex(root string, onWarn func(string)) (int, error) {
	entries, err := BuildIndex(root, LoadIndex(root), onWarn)
	if err != nil {
		return 0, err
	}
	out, err := json.MarshalIndent(entries, "", "  ")
	if err != nil {
		return 0, err
	}
	if err := os.MkdirAll(Dir(root), 0o755); err != nil {
		return 0, err
	}
	return len(entries), os.WriteFile(filepath.Join(Dir(root), IndexName), out, 0o644)
}

func mustRel(base, target string) string {
	rel, err := filepath.Rel(base, target)
	if err != nil {
		return filepath.Base(target)
	}
	return rel
}
