package mailersender

import (
	"net/mail"

	"ganigeorgiev.com/pocketbase/pocketbase/core"
	"ganigeorgiev.com/pocketbase/pocketbase/tools/mailer"
)

func build(app core.App) []*mailer.Message {
	goodFrom := mail.Address{Address: app.Settings().Meta.SenderAddress}
	badFrom := mail.Address{Address: "no-reply@example.com"} // want `hard-coded sender`
	var varFrom = mail.Address{Address: "other@example.com"} // want `hard-coded sender`
	return []*mailer.Message{
		{From: mail.Address{Address: app.Settings().Meta.SenderAddress}},
		{From: mail.Address{Address: "no-reply@example.com"}}, // want `hard-coded sender`
		{From: goodFrom},
		{From: badFrom},
		{From: varFrom},
	}
}
