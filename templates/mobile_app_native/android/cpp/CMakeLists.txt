cmake_minimum_required(VERSION 3.22)
project(nexus_game LANGUAGES C CXX ASM)

set(CMAKE_C_STANDARD 11)
set(CMAKE_CXX_STANDARD 17)

set(APP_OBJECT "${CMAKE_CURRENT_SOURCE_DIR}/native/app.o")
set_source_files_properties("${APP_OBJECT}" PROPERTIES EXTERNAL_OBJECT TRUE GENERATED TRUE)

file(GLOB NATIVE_ARCHIVES CONFIGURE_DEPENDS "${CMAKE_CURRENT_SOURCE_DIR}/native/app.xuobj.native/native-*.a")

set(GAME_SOURCES
    nexus_android_host.cpp
    native/host/phone/runtime.cc
    native/host/phone/game_runtime.cc
    native/host/phone/game_context.S
    "${APP_OBJECT}"
)
if(NATIVE_ARCHIVES)
    list(APPEND GAME_SOURCES native/app.xuobj.native/bridge.c)
endif()

add_library(nexus_game SHARED ${GAME_SOURCES})
target_compile_definitions(nexus_game PRIVATE XU_PHONE_GAME=1)
target_include_directories(nexus_game PRIVATE
    "${CMAKE_CURRENT_SOURCE_DIR}"
    "${CMAKE_CURRENT_SOURCE_DIR}/native/host/phone"
)
target_link_options(nexus_game PRIVATE
    "-Wl,-z,max-page-size=16384"
    "-Wl,--no-undefined"
    "-Wl,-z,relro"
    "-Wl,-z,now"
    "-Wl,-z,noexecstack"
    "-Wl,--export-dynamic"
)
target_link_libraries(nexus_game PRIVATE android log ${NATIVE_ARCHIVES})
