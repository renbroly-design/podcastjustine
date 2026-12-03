# Copié dans whisper.cpp/examples/acc-devices par la fabrication.
set(TARGET acc-devices)
add_executable(${TARGET} main.cpp)
target_link_libraries(${TARGET} PRIVATE ggml)
