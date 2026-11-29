package signature

import (
	"encoding/json"
	"os"
	"testing"
)

func TestGoldenVectors(t *testing.T) {
	var fixture struct {
		Secret    string
		Timestamp int64
		Vectors   []struct {
			Name, Raw, Signature, ExpectedAud string
			AudAccepted                       bool
		}
	}
	raw, err := os.ReadFile("golden-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, &fixture); err != nil {
		t.Fatal(err)
	}
	for _, vector := range fixture.Vectors {
		t.Run(vector.Name, func(t *testing.T) {
			body := []byte(vector.Raw)
			if Sign(fixture.Secret, body, fixture.Timestamp) != vector.Signature ||
				!Verify(fixture.Secret, body, vector.Signature, fixture.Timestamp) ||
				Verify(fixture.Secret, append(body, ' '), vector.Signature, fixture.Timestamp) ||
				Verify(fixture.Secret, body, vector.Signature, fixture.Timestamp+301) {
				t.Fatal("signature did not match the vector")
			}
			var envelope struct{ Aud string }
			if err := json.Unmarshal(body, &envelope); err != nil {
				t.Fatal(err)
			}
			if (envelope.Aud == vector.ExpectedAud) != vector.AudAccepted {
				t.Fatal("audience decision did not match the vector")
			}
		})
	}
}
