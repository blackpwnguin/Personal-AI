// src/lib/ai/ClientFactory.ts

import OllamaClient from './OllamaClient';
import AnthropicClient from './AnthropicClient'; // Assuming this is the name of your existing client
import { AnthropicPayload } from './OllamaClient'; // Reuse the type definition

// Define a common interface that both clients must satisfy
// This ensures type safety and consistency across the PAI codebase
export interface AIClient {
    // A simplified method signature that the main PAI logic will call
    // It accepts the Anthropic-style payload and returns the raw response object
    chatFromAnthropicPayload(payload: AnthropicPayload): Promise<any>;
    
    // Static helper to normalize the response text (if the clients don't handle it)
    extractText(response: any): string; 
}

// Load environment variables (Bun provides process.env)
const LLM_PROVIDER = process.env.LLM_PROVIDER?.toUpperCase();
const LLM_ENDPOINT = process.env.LLM_ENDPOINT;
const LLM_MODEL_NAME = process.env.LLM_MODEL_NAME;
const LLM_API_KEY = process.env.LLM_API_KEY;

// Original Anthropic config (assuming these still exist for the fallback)
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY;
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL;

// [Image of a software architecture diagram showing a Dispatcher layer routing requests 
// to two different service clients (Anthropic and Ollama) based on an environment variable]

/**
 * Factory function to select and instantiate the appropriate AI client.
 * This is the core logic for switching between Claude and your local LLM.
 * @returns {AIClient} The selected and initialized AI client.
 */
function getAIClient(): AIClient {
    if (LLM_PROVIDER === 'OLLAMA' && LLM_ENDPOINT && LLM_MODEL_NAME) {
        console.log(`[PAI Dispatcher] Using Local LLM: ${LLM_MODEL_NAME} at ${LLM_ENDPOINT}`);
        
        // Pass the required connection details to your new client
        return new OllamaClient(LLM_ENDPOINT, LLM_MODEL_NAME, LLM_API_KEY || 'ollama-dummy-key');
    }

    if (ANTHROPIC_API_KEY && ANTHROPIC_MODEL) {
        console.log(`[PAI Dispatcher] Using Anthropic Claude: ${ANTHROPIC_MODEL}`);
        
        // Return the existing Anthropic client instance
        // You may need to adjust the constructor call for the actual AnthropicClient implementation
        return new AnthropicClient(ANTHROPIC_API_KEY, ANTHROPIC_MODEL);
    }

    // Fallback or error handling if no valid client is configured
    throw new Error('AI Client not configured. Please set ANTHROPIC_API_KEY and ANTHROPIC_MODEL or LLM_PROVIDER, LLM_ENDPOINT, and LLM_MODEL_NAME.');
}

// Export a single, initialized instance for the rest of the application to use
export const AI = getAIClient();

// Now, in any part of the PAI codebase that needs an AI call (e.g., a Skill or Agent), 
// you can replace a direct call to the old client with:
//
// import { AI } from '~/lib/ai/ClientFactory';
// const response = await AI.chatFromAnthropicPayload(myAnthropicStylePayload);
// const text = AI.extractText(response); // Use the static helper from OllamaClient