package signature

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"regexp"
	"strconv"
)

var signature = regexp.MustCompile(`^t=(0|[1-9][0-9]{0,15}),v1=([0-9a-f]{64})$`)

func Sign(secret string, rawBody []byte, timestamp int64) string {
	t := strconv.FormatInt(timestamp, 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(t + "."))
	mac.Write(rawBody)
	return "t=" + t + ",v1=" + hex.EncodeToString(mac.Sum(nil))
}

func Verify(secret string, rawBody []byte, header string, now int64) bool {
	fields := signature.FindStringSubmatch(header)
	if fields == nil {
		return false
	}
	t, err := strconv.ParseInt(fields[1], 10, 64)
	return err == nil && t >= now-300 && t <= now+300 && hmac.Equal([]byte(header), []byte(Sign(secret, rawBody, t)))
}
