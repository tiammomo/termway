package main

import (
	"embed"
	"fmt"
	"github.com/tiammomo/termway/internal/gateway"
	"github.com/tiammomo/termway/internal/shell"
	"io/fs"
	"os"
)

//go:embed dist-full
var web embed.FS

func main() {
	assets, err := fs.Sub(web, "dist-full")
	if err != nil {
		panic(err)
	}
	tool := shell.New()
	err = gateway.Run(gateway.App{Name: "Termway", Port: 4313, Assets: assets, Close: tool.Close, Upgrade: tool.Upgrade})
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
