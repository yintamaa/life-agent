package extension

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
)

// A data directory backup must not include the key. Bind the ciphertext to
// this installation, plugin and connector, but allow upgrades in place.
type sessionFile struct {
	path  string
	scope [32]byte
}

func newSessionFile(data, dir, id string) (*sessionFile, error) {
	root, err := filepath.Abs(data)
	if err != nil {
		return nil, err
	}
	scope := sha256.Sum256([]byte("life-agent/session/v1\x00" + root + "\x00" + dir + "\x00" + id))
	return &sessionFile{path: filepath.Join(root, "sessions", hex.EncodeToString(scope[:])+".enc"), scope: scope}, nil
}

// Publish only complete files. Never replace an existing key when two
// independent hubs under the same OS user first save at the same time.
func writePrivate(path string, data []byte, replace bool) error {
	dir := filepath.Dir(path)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".session-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	if _, err = tmp.Write(data); err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if replace {
		return os.Rename(tmp.Name(), path)
	}
	return os.Link(tmp.Name(), path)
}

func readPrivate(path string, limit int64) ([]byte, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > limit || (runtime.GOOS != "windows" && info.Mode().Perm()&0077 != 0) {
		return nil, errors.New("invalid session file or permissions")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	actual, err := f.Stat()
	if err != nil || !os.SameFile(info, actual) {
		return nil, errors.New("session file changed")
	}
	return io.ReadAll(io.LimitReader(f, limit+1))
}

func sessionCipher(create bool) (cipher.AEAD, error) {
	dir, err := os.UserConfigDir()
	if err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "life-agent", "session.key")
	key, err := readPrivate(path, 32)
	if create && errors.Is(err, os.ErrNotExist) {
		key = make([]byte, 32)
		rand.Read(key)
		err = writePrivate(path, key, false)
		if errors.Is(err, os.ErrExist) {
			key, err = readPrivate(path, 32)
		}
	}
	if err != nil {
		return nil, err
	}
	if len(key) != 32 {
		return nil, errors.New("invalid session key")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	return cipher.NewGCMWithRandomNonce(block)
}

func (f *sessionFile) save(encoded string) error {
	aead, err := sessionCipher(true)
	if err != nil {
		return err
	}
	return writePrivate(f.path, aead.Seal(nil, nil, []byte(encoded), f.scope[:]), true)
}

func (f *sessionFile) load() (string, error) {
	data, err := readPrivate(f.path, (1<<20)+64)
	if errors.Is(err, os.ErrNotExist) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	aead, err := sessionCipher(false)
	if err != nil {
		return "", err
	}
	raw, err := aead.Open(nil, nil, data, f.scope[:])
	if err != nil {
		return "", err
	}
	return string(raw), nil
}

func (f *sessionFile) remove() error {
	err := os.Remove(f.path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}
