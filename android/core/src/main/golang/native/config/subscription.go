package config

import (
	"bytes"
	"errors"
	"os"
	"strings"

	"github.com/metacubex/mihomo/component/age"
	"github.com/metacubex/mihomo/roytools/subscription"
	"golang.org/x/text/encoding/unicode"
)

// Only normalize the draft; provider files and age-encrypted documents keep
// their own loaders. Android and Windows must agree on the selected group.
func normalizeProfile(file string) error {
	info, err := os.Stat(file)
	if err != nil {
		return err
	}
	if info.Size() > subscription.MaxBytes {
		return errors.New("订阅内容超过12MB")
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	original := string(data)
	if strings.HasPrefix(original, age.FileHeader) {
		return nil
	}
	if bytes.HasPrefix(data, []byte{0xff, 0xfe}) || bytes.HasPrefix(data, []byte{0xfe, 0xff}) {
		data, err = unicode.UTF16(unicode.LittleEndian, unicode.ExpectBOM).NewDecoder().Bytes(data)
		if err != nil {
			return errors.New("订阅文本编码无效")
		}
	}
	normalized, err := subscription.Normalize(string(data))
	if err != nil {
		return err
	}
	if normalized.Body == original {
		return nil
	}
	return os.WriteFile(file, []byte(normalized.Body), 0600)
}
