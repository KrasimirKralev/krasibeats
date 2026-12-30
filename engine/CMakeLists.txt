cmake_minimum_required(VERSION 3.22)
project(krasibeats_engine VERSION 1.0.0 LANGUAGES C CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_FLAGS_RELEASE "-O2 -g1 -DNDEBUG")
set(CMAKE_C_FLAGS_RELEASE "-O2 -g1 -DNDEBUG")
if(NOT CMAKE_BUILD_TYPE)
  set(CMAKE_BUILD_TYPE Release)
endif()

# Tracktion Engine and JUCE at the commits we test with, plus our patches. The script leaves its mark
# on what it downloads, is done at once when that is the right one, and replaces what an older
# version of it patched. Sources without its mark are your own and stay as they are.
set(TE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../third_party/tracktion_engine" CACHE PATH
    "Patched Tracktion Engine sources")
set(KB_FETCH_SOURCES "${CMAKE_CURRENT_SOURCE_DIR}/fetch-sources.sh")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${KB_FETCH_SOURCES}")
if(NOT EXISTS "${TE_DIR}/modules/juce/CMakeLists.txt" OR EXISTS "${TE_DIR}/.krasibeats-ready")
  execute_process(COMMAND bash "${KB_FETCH_SOURCES}" "${TE_DIR}" RESULT_VARIABLE KB_FETCH)
  if(NOT KB_FETCH EQUAL 0)
    message(FATAL_ERROR "Could not download the engine sources: run engine/fetch-sources.sh by hand")
  endif()
endif()
add_subdirectory(${TE_DIR}/modules/juce ${CMAKE_BINARY_DIR}/juce)
add_subdirectory(${TE_DIR}/modules ${CMAKE_BINARY_DIR}/tracktion)

# JUCE/TE modules compile once into this library; every engine target links it.
add_library(kb_te STATIC)
target_link_libraries(kb_te
  PRIVATE
    tracktion::tracktion_core
    tracktion::tracktion_engine
    tracktion::tracktion_graph
    juce::juce_audio_devices
    juce::juce_audio_processors
    juce::juce_audio_utils
    juce::juce_dsp
  PUBLIC
    juce::juce_recommended_config_flags
    "-latomic")
target_compile_definitions(kb_te PUBLIC
  JUCE_GLOBAL_MODULE_SETTINGS_INCLUDED=1
  JUCE_STANDALONE_APPLICATION=1
  JUCE_USE_CURL=0
  JUCE_WEB_BROWSER=0
  JUCE_PLUGINHOST_VST=0
  JUCE_PLUGINHOST_VST3=0
  JUCE_PLUGINHOST_AU=0
  JUCE_PLUGINHOST_LADSPA=0
  JUCE_PLUGINHOST_LV2=0
  JUCE_STRICT_REFCOUNTEDPOINTER=1
  JUCE_MODAL_LOOPS_PERMITTED=1
  JUCE_JACK=0
  JUCE_DISPLAY_SPLASH_SCREEN=0
  TRACKTION_ENABLE_TIMESTRETCH_SOUNDTOUCH=1
  TRACKTION_LOG_DEVICES=0)
target_include_directories(kb_te INTERFACE $<TARGET_PROPERTY:kb_te,INCLUDE_DIRECTORIES>)
target_compile_definitions(kb_te INTERFACE $<TARGET_PROPERTY:kb_te,COMPILE_DEFINITIONS>)
set_target_properties(kb_te PROPERTIES POSITION_INDEPENDENT_CODE ON)

find_package(PkgConfig REQUIRED)
pkg_check_modules(JACK REQUIRED IMPORTED_TARGET jack)

add_executable(krasibeats-engine
  src/Main.cpp
  src/EngineApp.cpp
  src/SocketServer.cpp
  src/SongMirror.cpp
  src/Effects.cpp
  src/GatePlugin.cpp
  src/LimiterPlugin.cpp
  src/DrumKit.cpp
  src/VirtualDriver.cpp
  src/JackDriver.cpp
  src/tests/SelfTests.cpp
  src/tests/EffectTests.cpp
  src/tests/DrumTests.cpp)
target_link_libraries(krasibeats-engine PRIVATE kb_te PkgConfig::JACK)
# Last place the engine looks for the drum kit: this source tree (dev builds and self-tests).
target_compile_definitions(krasibeats-engine PRIVATE
  KB_SOURCE_KIT_DIR="${CMAKE_CURRENT_SOURCE_DIR}/assets/kit")

install(TARGETS krasibeats-engine RUNTIME DESTINATION .)
install(DIRECTORY assets DESTINATION .)
