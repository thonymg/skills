package main

import (
	"golang.org/x/tools/go/analysis/multichecker"

	"pbcheck/checks"
)

func main() { multichecker.Main(checks.All...) }
