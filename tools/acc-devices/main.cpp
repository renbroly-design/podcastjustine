// Liste les moyens de calcul vus par le moteur de transcription (cartes graphiques et processeur),
// au format JSON, dans l'ordre utilisé par whisper-cli (option -dev). Licence MIT.
#include "ggml-backend.h"
#include <cstdio>
#include <string>

static std::string esc(const char * s) {
    std::string o;
    for (; s && *s; ++s) {
        if (*s == '"' || *s == '\\') o += '\\';
        if ((unsigned char) *s < 0x20) continue;
        o += *s;
    }
    return o;
}

int main() {
    ggml_backend_load_all();
    printf("[");
    int gpu = 0;
    const size_t n = ggml_backend_dev_count();
    for (size_t i = 0; i < n; i++) {
        ggml_backend_dev_t d = ggml_backend_dev_get(i);
        const enum ggml_backend_dev_type t = ggml_backend_dev_type(d);
        size_t fr = 0, tot = 0;
        ggml_backend_dev_memory(d, &fr, &tot);
        const bool is_gpu = t == GGML_BACKEND_DEVICE_TYPE_GPU || t == GGML_BACKEND_DEVICE_TYPE_IGPU;
        printf("%s{\"name\":\"%s\",\"description\":\"%s\",\"kind\":\"%s\",\"gpu\":%d,\"total\":%zu,\"free\":%zu,\"backend\":\"%s\"}",
            i ? "," : "", esc(ggml_backend_dev_name(d)).c_str(), esc(ggml_backend_dev_description(d)).c_str(),
            t == GGML_BACKEND_DEVICE_TYPE_GPU ? "gpu" : t == GGML_BACKEND_DEVICE_TYPE_IGPU ? "igpu" : t == GGML_BACKEND_DEVICE_TYPE_CPU ? "cpu" : "autre",
            is_gpu ? gpu++ : -1, tot, fr, esc(ggml_backend_reg_name(ggml_backend_dev_backend_reg(d))).c_str());
    }
    printf("]\n");
    return 0;
}
