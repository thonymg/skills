package fsclose

import "ganigeorgiev.com/pocketbase/pocketbase/core"

func good(app core.App) error {
	fsys, err := app.NewFilesystem()
	if err != nil {
		return err
	}
	defer fsys.Close()
	r, err := fsys.GetReader("k")
	if err != nil {
		return err
	}
	defer r.Close()
	return nil
}

func bad(app core.App) error {
	fsys, err := app.NewBackupsFilesystem() // want `never closed`
	if err != nil {
		return err
	}
	_, err = fsys.GetReader("k") // want `discarded`
	return err
}

func handleEarlyReturn(app core.App, fail bool) error {
	fsys, err := app.NewFilesystem() // want `not closed on all return paths`
	if err != nil {
		return err
	}
	if fail {
		return err
	}
	_ = fsys.Close()
	return nil
}

func closeAfterClosure(app core.App) error {
	fsys, _ := app.NewFilesystem()
	fn := func() error {
		return nil
	}
	_ = fn()
	_ = fsys.Close()
	return nil
}
