#pragma once

#include "EffectParams.h"
#include <tracktion_engine/tracktion_engine.h>

namespace kb
{

namespace te = tracktion;

// Tracktion plugin type that plays a song effect type, or empty for an unknown type.
juce::String pluginTypeForEffect (const juce::String& effectType);

// Sets the plugin's parameters from the resolved song values, converting units. Only values
// that differ are touched; returns how many changed.
int applyEffectParams (te::Plugin&, const juce::String& effectType, const EffectValues&);

} // namespace kb
