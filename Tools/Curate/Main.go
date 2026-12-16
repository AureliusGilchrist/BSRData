// Regenerates Characters/!index.json for the site. Run with:
//
//	cd BSRData/Tools/Curate && go run .
//
// It writes exactly one file, Characters/!index.json, from the per-character
// files in that folder. The other indexes are built by the sibling scripts
// GenerateBannerIndex.mjs, GenerateTeamIndex.mjs and GenerateIndexes.mjs.
package main

import (
	"fmt"
	"os"
	"path/filepath"

	"bsrdata/internal/charstore"
)

func main() {
	root, err := findRoot()
	if err != nil {
		panic(err)
	}
	fmt.Println("BSRData root:", root)
	fmt.Println("Characters:  ", charstore.Dir(root))

	n, err := charstore.WriteIndex(root, func(msg string) {
		fmt.Println("  !", msg)
	})
	if err != nil {
		fmt.Printf("  ! index regen: %v\n", err)
		os.Exit(1)
	}
	fmt.Printf("  + Characters/!index.json regenerated (%d characters)\n", n)
}

// findRoot locates the BSRData root whether this is run from BSRData/Tools/Curate
// (the documented way) or from BSRData itself.
func findRoot() (string, error) {
	wd, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for _, candidate := range []string{filepath.Join(wd, "..", ".."), filepath.Join(wd, ".."), wd} {
		if _, err := os.Stat(charstore.Dir(candidate)); err == nil {
			return candidate, nil
		}
	}
	return "", fmt.Errorf("could not find a %s dir from %s", charstore.DirName, wd)
}
